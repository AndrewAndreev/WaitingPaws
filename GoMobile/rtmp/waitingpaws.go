package rtmp

// Waiting Paws addition, copied into go2rtc's pkg/rtmp by GoMobile/build.sh.

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/AlexxIT/go2rtc/pkg/flv"
	"github.com/AlexxIT/go2rtc/pkg/flv/amf"
	"github.com/AlexxIT/go2rtc/pkg/tcp"
)

// StatusFunc receives what the server says about the stream: the code of each status message
// ("NetStream.Publish.Start", "NetStream.Publish.BadName"…) with its description.
type StatusFunc func(code, description string)

// AckFunc receives the server's acknowledgements: the bytes it has received so far (RTMP sequence number).
type AckFunc func(received uint32)

// ackWindow: we ask the server to acknowledge every this many bytes (RTMP Window Acknowledgement Size).
const ackWindow = 250_000

// DialPublishTimeout is DialPublish for a long live stream:
//   - time limits: the handshake and the commands get dialTimeout as a whole, every later write gets writeTimeout
//     (upstream has none, so a stream to a server that went silent hangs for as long as the system's TCP retries last);
//   - the commands of OBS and FFmpeg: tcUrl is the server and the app without the stream key (upstream sends the whole
//     address, key included), "type": "nonprivate";
//   - the server's answers are checked and reported: an `_error` to connect or publish, or another status than
//     NetStream.Publish.Start, fails the dial with the server's own words (upstream waits for a `_result` forever, and
//     takes a closed connection as success); later status messages go to onStatus while the stream lives.
//
// The returned Conn is also the writer for cons.WriteTo; Close ends the stream.
func DialPublishTimeout(rawURL string, cons *flv.Consumer, dialTimeout, writeTimeout time.Duration, onStatus StatusFunc, onAck AckFunc) (*Conn, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}

	raw, err := tcp.Dial(u, dialTimeout)
	if err != nil {
		return nil, err
	}

	conn := &deadlineConn{Conn: raw, timeout: writeTimeout}
	_ = raw.SetReadDeadline(time.Now().Add(dialTimeout))

	c, err := NewClient(conn, u)
	if err == nil {
		err = c.publishChecked(u, onStatus)
	}
	if err != nil {
		_ = raw.Close()
		return nil, err
	}
	_ = raw.SetReadDeadline(time.Time{})

	go c.watch(onStatus, onAck)

	cons.FormatName = "rtmp"
	cons.Protocol = "rtmp"
	cons.RemoteAddr = raw.RemoteAddr().String()

	return c, nil
}

func (c *Conn) publishChecked(u *url.URL, onStatus StatusFunc) error {
	tcURL := u.Scheme + "://" + u.Host + "/" + c.App
	b := amf.EncodeItems("connect", 1, map[string]any{
		"app":      c.App,
		"type":     "nonprivate",
		"flashVer": "FMLE/3.0 (compatible; FMSc/1.0)",
		"tcUrl":    tcURL,
	})
	if err := c.writeMessage(3, TypeCommand, 0, b); err != nil {
		return err
	}
	v, err := c.readAnswer(1)
	if err != nil {
		return fmt.Errorf("rtmp: no answer to connect: %w", err)
	}
	if code := getString(v, 3, "code"); v[0] != "_result" || code != "NetConnection.Connect.Success" {
		return statusError("connect", v)
	}
	// Ask for acknowledgements of what we send: the server's count of received bytes.
	if err = c.writeMessage(2, TypeServerBandwidth, 0, binary.BigEndian.AppendUint32(nil, ackWindow)); err != nil {
		return err
	}

	if err = c.writeReleaseStream(); err != nil {
		return err
	}

	b = amf.EncodeItems("createStream", 4, nil)
	if err = c.writeMessage(3, TypeCommand, 0, b); err != nil {
		return err
	}
	if v, err = c.readAnswer(4); err != nil {
		return fmt.Errorf("rtmp: no answer to createStream: %w", err)
	}
	if v[0] != "_result" || len(v) < 4 {
		return statusError("createStream", v)
	}
	if f, ok := v[3].(float64); ok {
		c.streamID = byte(f)
	} else {
		return statusError("createStream", v)
	}

	b = amf.EncodeItems("publish", 5, nil, c.Stream, "live")
	if err = c.writeMessage(3, TypeCommand, 0, b); err != nil {
		return err
	}
	v, err = c.readResponse(func(items []any) bool {
		return len(items) >= 3 && (items[0] == "onStatus" || (items[0] == "_error" && items[1] == float64(5)))
	})
	if err != nil {
		return fmt.Errorf("rtmp: no answer to publish: %w", err)
	}
	code, description := getString(v, 3, "code"), getString(v, 3, "description")
	if onStatus != nil {
		onStatus(code, description)
	}
	if v[0] != "onStatus" || code != "NetStream.Publish.Start" {
		return statusError("publish", v)
	}
	return nil
}

// readAnswer waits for the `_result` or `_error` to the command with this transaction id.
func (c *Conn) readAnswer(id float64) ([]any, error) {
	return c.readResponse(func(items []any) bool {
		return len(items) >= 3 && (items[0] == "_result" || items[0] == "_error") && items[1] == id
	})
}

// watch reads the server's messages while the stream lives (acknowledgements, status) and reports them.
func (c *Conn) watch(onStatus StatusFunc, onAck AckFunc) {
	for {
		msgType, _, b, err := c.readMessage()
		if err != nil {
			return
		}
		switch msgType {
		case typeAcknowledgement:
			if len(b) >= 4 && onAck != nil {
				onAck(binary.BigEndian.Uint32(b))
			}
		case TypeSetPacketSize:
			if len(b) >= 4 {
				c.rdPacketSize = uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
			}
		case TypeCommand:
			items, _ := amf.NewReader(b).ReadItems()
			if len(items) >= 1 && onStatus != nil && (items[0] == "onStatus" || items[0] == "_error") {
				onStatus(getString(items, 3, "code"), getString(items, 3, "description"))
			}
		}
	}
}

const typeAcknowledgement = 3

func statusError(command string, v []any) error {
	code, description := getString(v, 3, "code"), getString(v, 3, "description")
	if code == "" && description == "" {
		return errors.New("rtmp: the server refused " + command)
	}
	return fmt.Errorf("rtmp: %s: %s", command, strings.TrimSpace(code+" "+description))
}

// deadlineConn gives each write its own deadline.
type deadlineConn struct {
	net.Conn
	timeout time.Duration
}

func (c *deadlineConn) Write(b []byte) (int, error) {
	_ = c.Conn.SetWriteDeadline(time.Now().Add(c.timeout))
	return c.Conn.Write(b)
}
