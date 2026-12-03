package mobile

import (
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/AlexxIT/go2rtc/internal/streams"
	"github.com/AlexxIT/go2rtc/pkg/aac"
	"github.com/AlexxIT/go2rtc/pkg/core"
	"github.com/AlexxIT/go2rtc/pkg/flv"
	"github.com/AlexxIT/go2rtc/pkg/h264"
	"github.com/AlexxIT/go2rtc/pkg/h265"
	"github.com/AlexxIT/go2rtc/pkg/rtmp"
	"github.com/pion/rtp"
)

// BroadcastEvents receives a live stream's camera frames and status (the app implements it; called on Go's goroutines,
// the frame calls one at a time per track: return quickly, a slow app makes go2rtc drop that track's frames).
type BroadcastEvents interface {
	// Track: the camera stream gave a track. kind is "video" or "audio", codec go2rtc's name (H264, H265, OPUS, PCMA,
	// PCMU, AAC), fmtp the parameters (H.264/H.265 parameter sets, the AAC config).
	Track(kind string, codec string, clockRate int, channels int, fmtp string)
	// Video: one camera frame as AVCC (4-byte lengths), parameter sets before keyframes, timestamp at 90 kHz.
	Video(data []byte, timestamp int64)
	// Audio: one camera audio packet, timestamp at the track's clock rate.
	Audio(data []byte, timestamp int64)
	// KeyframeNeeded: a new connection to the server waits for a keyframe; frames before it are not sent.
	KeyframeNeeded()
	// State: the stream's status as JSON (broadcastStatus), on every change and every 2 s while connected.
	State(status string)
}

// broadcastStatus is what State reports. The server's key never leaves Go: Server is the host only.
type broadcastStatus struct {
	// State: "waiting" (for the app's first encoded frames), "connecting", "live", "retrying" (after Error, the next
	// try at RetryAt), "stopped".
	State   string `json:"state"`
	Error   string `json:"error,omitempty"`
	Server  string `json:"server,omitempty"`
	RetryAt int64  `json:"retryAt,omitempty"` // unix ms
	// LiveSince: unix ms, when the current connection started sending.
	LiveSince int64 `json:"liveSince,omitempty"`
	// Attempt: failed connections in a row (0 while a connection lives on).
	Attempt int `json:"attempt"`
	// Sent: bytes to the server over all connections; Rate: kbit/s over the last report period.
	Sent int64 `json:"sent"`
	Rate int   `json:"rate"`
	// Dropped: frames the network didn't take in time (the send queue was full), over all connections.
	Dropped int64 `json:"dropped"`
	// Source: the camera stream; CameraFrames: camera frames given to the app; CameraError: the last failed attach.
	Source       string `json:"source,omitempty"`
	CameraFrames int64  `json:"cameraFrames"`
	CameraError  string `json:"cameraError,omitempty"`
	// ServerSaid: the server's last status message ("NetStream.Publish.Start …"), as it said it.
	ServerSaid string `json:"serverSaid,omitempty"`
	// ServerAcks: acknowledgements from the server on the current connection; ServerReceived: the bytes it last
	// said it got (an experiment: does Telegram acknowledge a stream nobody is waiting for?).
	ServerAcks     int   `json:"serverAcks"`
	ServerReceived int64 `json:"serverReceived"`
}

// Broadcast is one live stream to an RTMP(S) server (a Telegram channel's stream): camera frames go to the app
// (BroadcastEvents.Video, Audio), the app re-encodes them as H.264 + AAC with its overlays and gives them back
// (PushVideo, PushAudio), and Go sends them out. Only outgoing connections: nothing listens, nothing is received.
type Broadcast struct {
	events BroadcastEvents
	dst    string
	server string
	audio  bool

	mu         sync.Mutex
	closed     bool
	wake       chan struct{}
	conn       *publishConn
	videoCodec *core.Codec
	audioCodec *core.Codec
	status     broadcastStatus

	srcMu  sync.Mutex
	src    string
	stream *streams.Stream
	source *broadcastSource
	srcGen int
}

const (
	broadcastDialTimeout  = 15 * time.Second
	broadcastWriteTimeout = 10 * time.Second
	broadcastReport       = 2 * time.Second
	// A connection shorter than this counts as a failed one for the back-off (a server that takes the stream and
	// drops it right away, e.g. for a wrong key, must not be hammered).
	broadcastShortLived = 10 * time.Second
)

var broadcastBackoff = []time.Duration{2 * time.Second, 5 * time.Second, 10 * time.Second, 20 * time.Second, 30 * time.Second}

// NewBroadcast prepares a stream to dst (rtmp:// or rtmps://, the key in the path). audio: the app pushes AAC too.
func NewBroadcast(dst string, audio bool, events BroadcastEvents) (*Broadcast, error) {
	u, err := url.Parse(strings.TrimSpace(dst))
	if err != nil {
		return nil, errors.New("broadcast: bad server address")
	}
	switch u.Scheme {
	case "rtmp", "rtmps":
	default:
		return nil, errors.New("broadcast: the address must start with rtmps:// or rtmp://")
	}
	if u.Host == "" || strings.Trim(u.Path, "/") == "" {
		return nil, errors.New("broadcast: the address has no server or no key")
	}
	b := &Broadcast{
		events: events,
		dst:    u.String(),
		server: u.Host,
		audio:  audio,
		wake:   make(chan struct{}, 1),
	}
	b.status = broadcastStatus{State: "waiting", Server: u.Host}
	return b, nil
}

// Start begins connecting; the first connection waits for the app's first keyframe (and audio format).
func (b *Broadcast) Start() {
	go b.run()
	go b.report()
}

// Stop ends the stream and detaches from the camera. The Broadcast can't be started again.
func (b *Broadcast) Stop() {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return
	}
	b.closed = true
	conn := b.conn
	b.conn = nil
	b.status.State = "stopped"
	b.status.LiveSince = 0
	b.mu.Unlock()
	if conn != nil {
		conn.close()
	}
	b.signal()
	b.detach()
	b.publishState()
}

// Status returns the current broadcastStatus as JSON.
func (b *Broadcast) Status() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.statusJSON()
}

// SetSource attaches to a go2rtc stream (by name) for the camera frames, leaving the previous one. It returns at once:
// go2rtc may take seconds to reach the camera; a failure shows in the status (CameraError) and SetSource can be
// called again.
func (b *Broadcast) SetSource(src string) {
	b.srcMu.Lock()
	b.srcGen++
	gen := b.srcGen
	b.detachLocked()
	b.src = src
	b.srcMu.Unlock()

	b.mu.Lock()
	b.status.Source = src
	b.status.CameraError = ""
	b.mu.Unlock()

	go func() {
		stream := streams.Get(src)
		if stream == nil {
			b.cameraError(gen, "stream not found: "+src)
			return
		}
		source := newBroadcastSource(b)
		if err := stream.AddConsumer(source); err != nil {
			b.cameraError(gen, err.Error())
			return
		}
		b.srcMu.Lock()
		if b.srcGen != gen || b.isClosed() {
			b.srcMu.Unlock()
			stream.RemoveConsumer(source)
			_ = source.Stop()
			return
		}
		b.stream = stream
		b.source = source
		b.srcMu.Unlock()
	}()
}

// PushVideo: one encoded H.264 frame as AVCC (4-byte lengths; keyframes start with SPS and PPS), timestampMs from
// the stream's own clock (monotonic, > 0).
func (b *Broadcast) PushVideo(data []byte, timestampMs int64, keyframe bool) {
	if keyframe {
		codec := h264.AVCCToCodec(data)
		if strings.Contains(codec.FmtpLine, "sprop-parameter-sets=") {
			b.mu.Lock()
			var old *publishConn
			if b.videoCodec == nil || b.videoCodec.FmtpLine != codec.FmtpLine {
				// A new picture size or profile: the server got the old parameters in the stream's header, so the
				// connection starts over with the new ones.
				if b.videoCodec != nil {
					old = b.conn
					b.conn = nil
				}
				b.videoCodec = codec
				b.signal()
			}
			b.mu.Unlock()
			if old != nil {
				old.close()
			}
		}
	}
	b.mu.Lock()
	conn := b.conn
	b.mu.Unlock()
	if conn != nil {
		// gomobile only lends the bytes for the call.
		conn.pushVideo(append([]byte(nil), data...), uint32(timestampMs*90), keyframe)
	}
}

// SetAudioFormat: the AAC-LC the app will push (needed before the first connection when audio is on).
func (b *Broadcast) SetAudioFormat(sampleRate int, channels int) {
	conf := aac.EncodeConfig(aac.TypeAACLC, uint32(sampleRate), byte(channels), false)
	codec := aac.ConfigToCodec(conf)
	b.mu.Lock()
	if b.audioCodec == nil || b.audioCodec.FmtpLine != codec.FmtpLine {
		b.audioCodec = codec
		b.signal()
	}
	b.mu.Unlock()
}

// PushAudio: one raw AAC-LC frame (1024 samples, no ADTS header), timestamp in samples (monotonic, > 0).
func (b *Broadcast) PushAudio(data []byte, timestamp int64) {
	b.mu.Lock()
	conn := b.conn
	b.mu.Unlock()
	if conn != nil {
		conn.pushAudio(append([]byte(nil), data...), uint32(timestamp))
	}
}

// internals

func (b *Broadcast) signal() {
	select {
	case b.wake <- struct{}{}:
	default:
	}
}

func (b *Broadcast) isClosed() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.closed
}

func (b *Broadcast) cameraError(gen int, text string) {
	b.srcMu.Lock()
	current := b.srcGen == gen
	b.srcMu.Unlock()
	if !current {
		return
	}
	b.mu.Lock()
	b.status.CameraError = text
	b.mu.Unlock()
	b.publishState()
}

func (b *Broadcast) detach() {
	b.srcMu.Lock()
	b.srcGen++
	b.detachLocked()
	b.srcMu.Unlock()
}

func (b *Broadcast) detachLocked() {
	if b.stream != nil && b.source != nil {
		b.stream.RemoveConsumer(b.source)
		_ = b.source.Stop()
	}
	b.stream = nil
	b.source = nil
}

// run keeps one connection to the server alive until Stop.
func (b *Broadcast) run() {
	attempt := 0
	for {
		// Wait until the app has encoded the first keyframe (and set the audio format).
		for {
			b.mu.Lock()
			closed := b.closed
			ready := b.videoCodec != nil && (!b.audio || b.audioCodec != nil)
			b.mu.Unlock()
			if closed {
				return
			}
			if ready {
				break
			}
			<-b.wake
		}

		b.mu.Lock()
		b.status.State = "connecting"
		b.status.Error = ""
		b.status.RetryAt = 0
		video, audio := b.videoCodec, b.audioCodec
		b.mu.Unlock()
		b.publishState()

		b.mu.Lock()
		b.status.ServerAcks = 0
		b.status.ServerReceived = 0
		b.mu.Unlock()
		conn, err := dialPublish(b.dst, video, audio, b.serverSaid, b.serverAck)
		started := time.Now()
		if err == nil {
			b.mu.Lock()
			if b.closed {
				b.mu.Unlock()
				conn.close()
				return
			}
			b.conn = conn
			b.status.State = "live"
			b.status.LiveSince = started.UnixMilli()
			b.status.Attempt = attempt
			b.mu.Unlock()
			b.publishState()
			b.events.KeyframeNeeded()

			err = conn.wait()

			b.mu.Lock()
			if b.conn == conn {
				b.conn = nil
			}
			b.status.Sent += conn.sentSinceReport()
			b.status.Dropped += conn.droppedSinceReport()
			b.status.LiveSince = 0
			b.mu.Unlock()
			conn.close()
		}

		if b.isClosed() {
			return
		}
		if err == nil {
			// Closed on purpose to apply new parameters (PushVideo): reconnect at once.
			attempt = 0
			continue
		}
		if time.Since(started) > broadcastShortLived && conn != nil {
			attempt = 0
		}
		delay := broadcastBackoff[min(attempt, len(broadcastBackoff)-1)]
		attempt++

		b.mu.Lock()
		b.status.State = "retrying"
		b.status.Error = cleanError(err, b.dst)
		b.status.Attempt = attempt
		b.status.RetryAt = time.Now().Add(delay).UnixMilli()
		b.mu.Unlock()
		b.publishState()

		select {
		case <-time.After(delay):
		case <-b.wake: // Stop, or new parameters: try at once
		}
	}
}

// serverSaid keeps the server's latest status message for the status.
func (b *Broadcast) serverSaid(code, description string) {
	text := strings.TrimSpace(code + " " + description)
	b.mu.Lock()
	b.status.ServerSaid = cleanError(errors.New(text), b.dst)
	b.mu.Unlock()
	b.publishState()
}

// serverAck counts the server's acknowledgements.
func (b *Broadcast) serverAck(received uint32) {
	b.mu.Lock()
	b.status.ServerAcks++
	b.status.ServerReceived = int64(received)
	b.mu.Unlock()
}

// report sends the status every few seconds while the stream runs (traffic, camera frames).
func (b *Broadcast) report() {
	ticker := time.NewTicker(broadcastReport)
	defer ticker.Stop()
	for range ticker.C {
		b.mu.Lock()
		if b.closed {
			b.mu.Unlock()
			return
		}
		if b.conn != nil {
			sent := b.conn.sentSinceReport()
			b.status.Sent += sent
			b.status.Rate = int(sent * 8 / 1000 / int64(broadcastReport/time.Second))
			b.status.Dropped += b.conn.droppedSinceReport()
		} else {
			b.status.Rate = 0
		}
		b.mu.Unlock()

		b.srcMu.Lock()
		var frames int64
		if b.source != nil {
			frames = b.source.frames()
		}
		b.srcMu.Unlock()

		b.mu.Lock()
		b.status.CameraFrames = frames
		b.mu.Unlock()
		b.publishState()
	}
}

func (b *Broadcast) statusJSON() string {
	data, _ := json.Marshal(b.status)
	return string(data)
}

func (b *Broadcast) publishState() {
	b.mu.Lock()
	status := b.statusJSON()
	b.mu.Unlock()
	b.events.State(status)
}

// cleanError keeps the key out of error texts (url.Error and the RTMP client quote the whole address).
func cleanError(err error, dst string) string {
	text := err.Error()
	if u, perr := url.Parse(dst); perr == nil {
		if key := strings.Trim(u.Path, "/"); key != "" {
			text = strings.ReplaceAll(text, dst, u.Scheme+"://"+u.Host+"/…")
			text = strings.ReplaceAll(text, key, "…")
			if i := strings.LastIndexByte(key, '/'); i >= 0 && len(key)-i > 4 {
				text = strings.ReplaceAll(text, key[i+1:], "…")
			}
		}
	}
	return text
}

// publishConn is one RTMP connection with its own tracks: frames go out only from the first keyframe on.
type publishConn struct {
	cons  *flv.Consumer
	conn  *rtmp.Conn
	video *core.Receiver
	audio *core.Receiver

	mu        sync.Mutex
	started   bool
	lastSent  int
	lastDrops int
	once      sync.Once
}

func dialPublish(dst string, videoCodec, audioCodec *core.Codec, onStatus rtmp.StatusFunc, onAck rtmp.AckFunc) (*publishConn, error) {
	c := &publishConn{cons: flv.NewConsumer()}

	vmedia := &core.Media{Kind: core.KindVideo, Direction: core.DirectionRecvonly, Codecs: []*core.Codec{videoCodec}}
	c.video = core.NewReceiver(vmedia, videoCodec)
	if err := c.cons.AddTrack(c.cons.Medias[0], videoCodec, c.video); err != nil {
		return nil, err
	}
	if audioCodec != nil {
		amedia := &core.Media{Kind: core.KindAudio, Direction: core.DirectionRecvonly, Codecs: []*core.Codec{audioCodec}}
		c.audio = core.NewReceiver(amedia, audioCodec)
		if err := c.cons.AddTrack(c.cons.Medias[1], audioCodec, c.audio); err != nil {
			return nil, err
		}
	}

	conn, err := rtmp.DialPublishTimeout(dst, c.cons, broadcastDialTimeout, broadcastWriteTimeout, onStatus, onAck)
	if err != nil {
		_ = c.cons.Stop()
		return nil, err
	}
	c.conn = conn
	return c, nil
}

// wait sends until the connection fails or is closed: nil when closed on purpose (close).
func (c *publishConn) wait() error {
	_, err := c.cons.WriteTo(c.conn)
	if errors.Is(err, io.ErrClosedPipe) {
		return nil
	}
	if err == nil {
		err = errors.New("the connection ended")
	}
	return err
}

func (c *publishConn) close() {
	c.once.Do(func() {
		_ = c.conn.Close()
		_ = c.cons.Stop()
		c.video.Close()
		if c.audio != nil {
			c.audio.Close()
		}
	})
}

func (c *publishConn) pushVideo(payload []byte, timestamp uint32, keyframe bool) {
	c.mu.Lock()
	if !c.started && !keyframe {
		c.mu.Unlock()
		return
	}
	c.started = true
	c.mu.Unlock()
	c.write(c.video, payload, timestamp)
}

func (c *publishConn) pushAudio(payload []byte, timestamp uint32) {
	if c.audio == nil {
		return
	}
	c.mu.Lock()
	started := c.started
	c.mu.Unlock()
	if started {
		c.write(c.audio, payload, timestamp)
	}
}

func (c *publishConn) write(track *core.Receiver, payload []byte, timestamp uint32) {
	track.WriteRTP(&rtp.Packet{Header: rtp.Header{Timestamp: timestamp}, Payload: payload})
}

func (c *publishConn) sentSinceReport() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	sent := c.cons.Send
	delta := sent - c.lastSent
	c.lastSent = sent
	return int64(delta)
}

// droppedSinceReport: packets the senders dropped because their queue was full (the network was slower than the
// stream), since the last call.
func (c *publishConn) droppedSinceReport() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	drops := 0
	for _, sender := range c.cons.Senders {
		drops += sender.Drops
	}
	delta := drops - c.lastDrops
	c.lastDrops = drops
	return int64(delta)
}

// broadcastSource is the Broadcast's viewer of the camera stream: it hands the frames to the app as they are.
type broadcastSource struct {
	core.Connection
	b *Broadcast

	mu    sync.Mutex
	count int64
}

func newBroadcastSource(b *Broadcast) *broadcastSource {
	medias := []*core.Media{{
		Kind:      core.KindVideo,
		Direction: core.DirectionSendonly,
		Codecs:    []*core.Codec{{Name: core.CodecH264}, {Name: core.CodecH265}},
	}}
	if b.audio {
		medias = append(medias, &core.Media{
			Kind:      core.KindAudio,
			Direction: core.DirectionSendonly,
			Codecs: []*core.Codec{
				{Name: core.CodecOpus}, {Name: core.CodecPCMA}, {Name: core.CodecPCMU}, {Name: core.CodecAAC},
			},
		})
	}
	return &broadcastSource{
		Connection: core.Connection{ID: core.NewID(), FormatName: "broadcast", Medias: medias},
		b:          b,
	}
}

func (s *broadcastSource) frames() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.count
}

func (s *broadcastSource) AddTrack(media *core.Media, _ *core.Codec, track *core.Receiver) error {
	codec := track.Codec
	sender := core.NewSender(media, codec)
	events := s.b.events
	events.Track(media.Kind, codec.Name, int(codec.ClockRate), int(codec.Channels), codec.FmtpLine)

	switch codec.Name {
	case core.CodecH264, core.CodecH265:
		handler := func(pkt *rtp.Packet) {
			s.mu.Lock()
			s.count++
			s.mu.Unlock()
			events.Video(pkt.Payload, int64(pkt.Timestamp))
		}
		switch {
		case codec.Name == core.CodecH264 && codec.IsRTP():
			sender.Handler = h264.RTPDepay(codec, handler)
		case codec.Name == core.CodecH264:
			sender.Handler = h264.RepairAVCC(codec, handler)
		case codec.IsRTP():
			sender.Handler = h265.RTPDepay(codec, handler)
		default:
			sender.Handler = h265.RepairAVCC(codec, handler)
		}
	default:
		handler := func(pkt *rtp.Packet) {
			events.Audio(pkt.Payload, int64(pkt.Timestamp))
		}
		if codec.Name == core.CodecAAC && codec.IsRTP() {
			sender.Handler = aac.RTPDepay(handler)
		} else {
			sender.Handler = handler
		}
	}

	sender.HandleRTP(track)
	s.Senders = append(s.Senders, sender)
	return nil
}
