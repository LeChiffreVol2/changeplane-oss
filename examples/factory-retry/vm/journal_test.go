package main

import (
	"bytes"
	"errors"
	"testing"
)

// File offsets behave like a zero-filled block image. Short writes, IO
// failures and faults are injected without starting a VM or using a model.
type image struct {
	data              []byte
	syncFailed, short bool
}

func blank() *image                                      { return &image{data: make([]byte, page+slots*stride)} }
func (m *image) ReadAt(b []byte, pos int64) (int, error) { return copy(b, m.data[pos:]), nil }
func (m *image) WriteAt(b []byte, pos int64) (int, error) {
	if m.short {
		b = b[:len(b)/2]
	}
	return copy(m.data[pos:], b), nil
}
func (m *image) Sync() error {
	if m.syncFailed {
		return errors.New("flush failed")
	}
	return nil
}
func held(t *testing.T, fn func()) {
	t.Helper()
	defer func() {
		if recover() != "journal held" {
			t.Fatal("did not hold")
		}
	}()
	fn()
}

var ready = []byte(`{"body":{"sequence":0,"phase":"READY"}}`)
var lost = []byte(`{"body":{"sequence":1,"phase":"STREAMING","detail":{"id":"web","attempt":1}}}`)
var complete = []byte(`{"body":{"sequence":1,"phase":"GENERATED","detail":{"id":"web","attempt":2}}}`)

func stop(t *testing.T, j *journal, b []byte) {
	t.Helper()
	defer func() {
		if recover() != "hard stop" {
			t.Fatal("missing fault")
		}
	}()
	j.append(b, func(_ string, seq, n, total int) {
		if seq != 1 || n != total/2 {
			t.Fatal("wrong cut")
		}
		panic("hard stop")
	})
}

func TestLostFirstCopyBurnsSlot(t *testing.T) {
	m := blank()
	j := scan(m)
	j.append(ready, nil)
	stop(t, j, lost)
	k := scan(m)
	if len(k.records) != 1 || k.next != 2 || k.interrupted != 1 {
		t.Fatal("lost reservation")
	}
	k.append(complete, nil)
	final := scan(m)
	if len(final.records) != 2 || final.next != 3 || !bytes.Equal(final.records[1], complete) {
		t.Fatal("reused slot")
	}
}

func TestReplicaRepairIsDeferredAndRepeatable(t *testing.T) {
	m := blank()
	j := scan(m)
	j.append(ready, nil)
	stop(t, j, complete)
	dst := offset(1) + page + limit
	before := read(m, dst, len(complete))
	k := scan(m)
	if !bytes.Equal(read(m, dst, len(complete)), before) || len(k.pending) != 2 || len(k.records) != 2 {
		t.Fatal("premature repair")
	}
	m.syncFailed = true
	held(t, k.restore)
	m.syncFailed = false
	k = scan(m)
	k.restore()
	if len(scan(m).pending) != 0 || !bytes.Equal(read(m, dst, len(complete)), complete) {
		t.Fatal("repair not durable")
	}
}
func TestConflictingBytesAndMissingDurableTail(t *testing.T) {
	m := blank()
	j := scan(m)
	j.append(ready, nil)
	j.append(complete, nil)
	p := offset(1)
	for _, pos := range []int64{p, p + page, p + page + limit, p + stride - page} {
		m.data[pos] ^= 1
		held(t, func() { scan(m) })
		m.data[pos] ^= 1
	}
	clear(m.data[p+page : p+stride-page])
	held(t, func() { scan(m) })
}
func TestRestoreRechecksDestination(t *testing.T) {
	m := blank()
	j := scan(m)
	j.append(ready, nil)
	stop(t, j, complete)
	k := scan(m)
	m.data[offset(1)+page+limit] ^= 1
	held(t, k.restore)
}
func TestFailedWritesNeverAdvance(t *testing.T) {
	for _, short := range []bool{true, false} {
		m := blank()
		j := scan(m)
		m.short = short
		m.syncFailed = !short
		held(t, func() { j.append(ready, nil) })
		if len(j.records) != 0 || j.next != 0 {
			t.Fatal("write failure advanced journal")
		}
	}
}
func TestOnlyTornSiblingIsReplaced(t *testing.T) {
	for _, pos := range []int64{offset(0) + page, offset(0) + page + limit} {
		m := blank()
		scan(m).append(ready, nil)
		clear(m.data[pos+9 : pos+int64(len(ready))])
		k := scan(m)
		if len(k.pending) != 1 || k.pending[0].pos != pos {
			t.Fatal("wrong repair target")
		}
		k.restore()
		if k.repaired != 1 || !bytes.Equal(read(m, pos, len(ready)), ready) || len(scan(m).pending) != 0 {
			t.Fatal("incomplete repair")
		}
	}
}
func TestSequenceAndGap(t *testing.T) {
	m := blank()
	j := scan(m)
	held(t, func() { j.append(lost, nil) })
	j.append(ready, nil)
	j.append(complete, nil)
	clear(m.data[page : page+stride])
	held(t, func() { scan(m) })
}
