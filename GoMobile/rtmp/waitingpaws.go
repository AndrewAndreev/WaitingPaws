package rtmp

// Waiting Paws addition, copied into go2rtc's pkg/rtmp by GoMobile/build.sh.

import (
	"net"
	"net/url"
	"time"

	"github.com/AlexxIT/go2rtc/pkg/flv"
	"github.com/AlexxIT/go2rtc/pkg/tcp"
)

// DialPublishTimeout is DialPublish with time limits, for a live stream that must notice a dead network: the
// handshake and the publish commands get dialTimeout as a whole, and every later write gets writeTimeout (upstream
// has none, so a stream to a server that went silent hangs for as long as the system's TCP retries last, minutes).
// The returned Conn is also the writer for cons.WriteTo; Close ends the stream.
func DialPublishTimeout(rawURL string, cons *flv.Consumer, dialTimeout, writeTimeout time.Duration) (*Conn, error) {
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

	client, err := NewClient(conn, u)
	if err != nil {
		_ = raw.Close()
		return nil, err
	}
	if err = client.publish(); err != nil {
		_ = raw.Close()
		return nil, err
	}
	// publish() also returns nil when the connection closed before the server answered (upstream treats it as
	// "YouTube didn't say anything"): a server that refuses the key may do that, and then the first write fails.
	// The reader started by publish() keeps reading the server's messages for as long as the stream lives.
	_ = raw.SetReadDeadline(time.Time{})

	cons.FormatName = "rtmp"
	cons.Protocol = "rtmp"
	cons.RemoteAddr = raw.RemoteAddr().String()

	return client, nil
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
