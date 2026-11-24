package core

import (
	"sync"
	"sync/atomic"
	"testing"
)

// handedBack stands for net/http's response writer: once the handler returned (WriteTo unblocked), net/http hands its
// bufio.Writer back to a pool, and a write after that is the Mac app's crash of 2026-11-24 (nil pointer in
// bufio.(*Writer).Flush under core.(*WriteBuffer).Write, a recording's stream.mp4 closed on a camera switch).
type handedBack struct {
	first    sync.Once
	ready    chan struct{}
	returned atomic.Bool
	late     atomic.Int64
}

func (w *handedBack) Write(p []byte) (int, error) {
	w.first.Do(func() { close(w.ready) })
	if w.returned.Load() {
		w.late.Add(1)
	}
	return len(p), nil
}

func TestNoWriteAfterTheHandlerReturned(t *testing.T) {
	for round := 0; round < 50; round++ {
		buffer := NewWriteBuffer(nil)
		out := &handedBack{ready: make(chan struct{})}
		_, _ = buffer.Write([]byte("init")) // the mp4 init segment, before WriteTo

		handler := make(chan struct{})
		go func() {
			_, _ = buffer.WriteTo(out) // handlerMP4 waits here until the consumer stops
			out.returned.Store(true)
			close(handler)
		}()
		<-out.ready

		// The track senders keep handing over frames from their queues (256 deep for video here).
		var senders sync.WaitGroup
		for i := 0; i < 8; i++ {
			senders.Add(1)
			go func() {
				defer senders.Done()
				for j := 0; j < 20000; j++ {
					if _, err := buffer.Write([]byte("frame")); err != nil {
						return
					}
				}
			}()
		}

		_ = buffer.Close() // the client went away: cons.Stop() → Transport.Close()
		<-handler
		senders.Wait()

		if n := out.late.Load(); n > 0 {
			t.Fatalf("round %d: %d writes after the handler returned", round, n)
		}
		if _, err := buffer.Write([]byte("late")); err == nil {
			t.Fatal("a write after Close must fail")
		}
	}
}
