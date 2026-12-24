package main

import (
	"bytes"
	"crypto/ed25519"
	"testing"
)

type fixture struct {
	drive *image
	seed  []byte
	l     launch
	now   int64
}

func trial() *fixture {
	seed := bytes.Repeat([]byte{7}, 32)
	return &fixture{&image{data: make([]byte, 32*1024*1024)}, seed, launch{digest(seed), digest([]byte("runtime")), window + 10, false}, 15}
}
func (f *fixture) boot() *controller {
	return openController(f.l, f.seed, f.drive, func() int64 { return f.now })
}
func gone(t *testing.T, fn func()) {
	t.Helper()
	defer func() {
		if recover() != "cut" {
			t.Fatal("missing power cut")
		}
	}()
	fn()
}
func interrupt(c *controller) {
	cut := func(string, int, int, int) { panic("cut") }
	c.append("STREAMING", nil, cut)
	p := search(c.job, 0, nil)
	c.append("GENERATED", &p, cut)
}
func TestSimultaneousRecovery(t *testing.T) {
	f := trial()
	first := f.boot()
	gone(t, func() { first.advance(interrupt) })
	second := f.boot()
	if second.last.Phase != "IN_FLIGHT" || second.log.interrupted != 1 {
		t.Fatal("first interruption")
	}
	gone(t, func() { second.advance(interrupt) })
	third := f.boot()
	if third.last.Phase != "GENERATED" || third.log.repaired != 1 || third.last.Detail.Attempt != 2 || third.job.Request != first.job.Request {
		t.Fatal("lost assignment")
	}
	third.advance(nil)
	before := digest(f.drive.data)
	f.now = f.l.Deadline + 1
	fourth := f.boot()
	fourth.advance(nil)
	if fourth.result.Combined != third.result.Combined || fourth.head != third.head || len(fourth.log.records) != 8 || digest(f.drive.data) != before {
		t.Fatal("sealed replay mutated state")
	}
}
func TestWrongVolumeTimeRuntimeAndMissingTail(t *testing.T) {
	f := trial()
	c := f.boot()
	c.append("READY", nil, nil)
	c.append("IN_FLIGHT", nil, nil)
	base := f.l
	f.l.Runtime = digest([]byte("other"))
	held(t, func() { f.boot() })
	f.l = base
	f.l.Volume = digest([]byte("other disk"))
	held(t, func() { f.boot() })
	f.l = base
	f.now = f.l.Deadline
	held(t, func() { f.boot() })
	f.now = 14
	held(t, func() { f.boot() })
	f.now = 16
	clear(f.drive.data[offset(1):offset(2)])
	held(t, func() { f.boot() })
}
func TestInvalidSignatureCannotRepair(t *testing.T) {
	f := trial()
	c := f.boot()
	c.append("READY", nil, nil)
	// Make a physically valid primary with a bad signature and torn replica.
	var r signed
	decode(c.log.records[0], &r)
	r.Signature[0] ^= 1
	data := encoded(r)
	tag := descriptor(0, data)
	pos := offset(0)
	copy(f.drive.data[pos:], tag)
	copy(f.drive.data[pos+page:], data)
	clear(f.drive.data[pos+page+limit : pos+stride])
	clear(f.drive.data[witness : witness+page])
	before := digest(f.drive.data)
	held(t, func() { f.boot() })
	if before != digest(f.drive.data) {
		t.Fatal("repaired prior to verification")
	}
}
func TestNoThirdInvocationOrScopeExpansion(t *testing.T) {
	f := trial()
	c := f.boot()
	c.append("READY", nil, nil)
	for i := 0; i < 2; i++ {
		c.append("IN_FLIGHT", nil, nil)
		c.append("INTERRUPTED", nil, nil)
	}
	before := digest(f.drive.data)
	held(t, func() { f.boot().advance(nil) })
	if before != digest(f.drive.data) {
		t.Fatal("attempt reset")
	}
	// A correctly signed, physically committed, but invalid state is still refused.
	b := c.last
	b.Detail.ID = "api"
	b.Sequence++
	b.Previous = c.head
	b.Phase = "IN_FLIGHT"
	c.log.append(encoded(signed{b, ed25519.Sign(c.key, signing(b))}), nil)
	held(t, func() { f.boot() })
}
func TestSearchFollowsTheTask(t *testing.T) {
	task := retryTask("test")
	for i := 0; i < 16; i++ {
		p := search(task, i, nil)
		if p.Mask != 15 || p.Tried != (i^15)+1 {
			t.Fatal("wrong repair")
		}
	}
	task.Examples = []example{{"pp", 2}}
	if search(task, 15, nil).Mask&reuse != 0 {
		t.Fatal("fixed answer ignored changed behavior")
	}
}
func TestPinnedButIncompleteWitness(t *testing.T) {
	f := trial()
	f.boot().append("READY", nil, nil)
	clear(f.drive.data[witness+26 : witness+page])
	held(t, func() { f.boot() })
}

func TestAgentCannotSelectSourceOrMintAnAttempt(t *testing.T) {
	f := trial()
	c := f.boot()
	c.append("READY", nil, nil)
	c.append("IN_FLIGHT", nil, nil)
	c.append("STREAMING", nil, nil)
	before := digest(f.drive.data)
	p := search(c.job, 0, nil)
	p.Source = "export function makeRetry(request) { return request; }"
	held(t, func() { f.boot().append("GENERATED", &p, nil) })
	p = search(c.job, 0, nil)
	p.Tried = 0
	held(t, func() { f.boot().append("GENERATED", &p, nil) })
	if before != digest(f.drive.data) {
		t.Fatal("published unverified work")
	}
}

func TestControllerNeverRegeneratesAfterApplied(t *testing.T) {
	f := trial()
	c := f.boot()
	c.append("READY", nil, nil)
	c.append("IN_FLIGHT", nil, nil)
	c.append("STREAMING", nil, nil)
	p := search(c.job, 0, nil)
	c.append("GENERATED", &p, nil)
	c.append("APPLIED", nil, nil)
	reboot := f.boot()
	reboot.advance(nil)
	if reboot.result.Combined != c.result.Combined || len(reboot.log.records) != 6 {
		t.Fatal("second application")
	}
}
