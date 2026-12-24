//go:build linux

// Host qualification only. The mock protocols are intentionally not real CLI protocols.
package main

import (
	"bufio"
	"bytes"
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

type pin struct {
	Client, Volume, Head, Runtime string
	Deadline                      int64
}
type receipt struct {
	Body struct {
		Sequence int
		Phase    string
		Detail   struct {
			ID      string
			Attempt int
		}
		Clock                       int64
		Previous, Subject, Revision string
	}
	Tag string
}

func encode(value any) []byte { b, e := json.Marshal(value); check(e == nil); return b }
func hash(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }
func stamp(value receipt, key []byte) string {
	m := hmac.New(sha256.New, key)
	m.Write(encode(value.Body))
	return fmt.Sprintf("%x", m.Sum(nil))
}
func compute(head string) string {
	content := "tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\nparent " + head + "\nauthor Local <local@example.invalid> 1 +0000\ncommitter Local <local@example.invalid> 1 +0000\n\nsynthetic receipt\n"
	return fmt.Sprintf("%x", sha1.Sum([]byte(fmt.Sprintf("commit %d\x00%s", len(content), content))))
}

// A one-boot pipe key never gives the unprivileged peer access to the ledger key.
func signReply(session, message string) string {
	h := hmac.New(sha256.New, []byte(session))
	h.Write([]byte(message))
	return fmt.Sprintf("%x", h.Sum(nil))
}
func worker() {
	check(os.Getuid() == 65534)
	_, err := os.Open("/dev/vda")
	check(os.IsPermission(err))
	reader := bufio.NewScanner(os.Stdin)
	check(reader.Scan())
	session := reader.Text()
	check(len(session) == 64)
	reply := func(value string) { fmt.Println(value, signReply(session, value)) }
	for reader.Scan() {
		fields := strings.Fields(reader.Text())
		check(len(fields) == 2)
		switch fields[0] {
		case "PING":
			reply("LIVE " + fields[1])
		case "TURN":
			reply("TURN_ACK " + fields[1])
		case "MESSAGE":
			reply("MESSAGE_ACK " + fields[1])
		case "EXECUTE":
			reply("RESULT " + compute(fields[1]))
		default:
			panic("unexpected operation")
		}
	}
}
func main() {
	if os.Getpid() != 1 {
		worker()
		return
	}
	defer func() {
		if recover() != nil {
			send("HELD")
			poweroff()
		}
	}()
	check(syscall.Mount("proc", "/proc", "proc", 0, "") == nil)
	raw(0)
	boot, e := os.ReadFile("/proc/sys/kernel/random/boot_id")
	check(e == nil)
	data, e := os.ReadFile("/pin")
	check(e == nil)
	var p pin
	check(json.Unmarshal(data, &p) == nil && (p.Client == "codex-peer" || p.Client == "claude-peer"))
	d, e := os.OpenFile("/dev/vda", os.O_RDWR, 0)
	check(e == nil)
	header := read(d, 0, page)
	key := header[8:40]
	check(string(header[:8]) == magic && hash(key) == p.Volume && hash(header[:40]) == fmt.Sprintf("%x", header[40:72]))
	control, e := os.ReadFile("/control")
	check(e == nil)
	var current struct {
		Head, Client, Effect, Prior string
		Authorized, WrongKey        bool
		LastClock                   int64
	}
	check(json.Unmarshal(control, &current) == nil && current.Authorized && current.Head == p.Head && current.Client == p.Client)
	ledger := scan(d)
	subject := hash(data)
	previous := subject
	phases := []string{"QUEUED", "STARTED", "ACKNOWLEDGED", "STARTED", "ACKNOWLEDGED", "STREAMING", "EXECUTED", "REVISION", "SEALED"}
	tries := []int{0, 1, 1, 2, 2, 2, 2, 2, 2}
	expected := compute(p.Head)
	time.Sleep(time.Second)
	var last int64
	now := func() int64 {
		t := time.Now().UnixMilli()
		check(t >= last && t <= p.Deadline && t >= p.Deadline-900000)
		return t
	}
	for i, b := range ledger.records {
		var r receipt
		check(json.Unmarshal(b, &r) == nil && bytes.Equal(encode(r), b))
		check(r.Tag == stamp(r, key) && r.Body.Previous == previous && r.Body.Subject == subject)
		check(r.Body.Sequence == i && r.Body.Detail.ID == "web" && r.Body.Clock >= p.Deadline-900000)
		check(r.Body.Phase == phases[i] && r.Body.Detail.Attempt == tries[i] && r.Body.Clock >= last && r.Body.Clock <= now())
		if i >= 6 {
			check(r.Body.Revision == expected)
		}
		previous = hash(b)
		last = r.Body.Clock
	}
	// Completed state is a single idempotent local effect, indexed by the pinned request.
	marker := read(d, 30*1024*1024, page)
	check(current.Prior == previous && now() >= current.LastClock)
	if !zero(marker) {
		check(current.Effect == "present" && zero(marker[40:]))
		check(len(ledger.records) >= 7 && string(marker[:40]) == expected)
	} else {
		check(current.Effect == "absent" && len(ledger.records) < 7)
	}
	announce := func() {
		ledger.restore()
		send("BOOT %s %d %d", strings.TrimSpace(string(boot)), len(ledger.records), ledger.interrupted)
	}
	if len(ledger.records) == len(phases) {
		check(!zero(marker))
		announce()
		send("DONE %s", expected)
		poweroff()
	}
	child := exec.Command("/init", "peer")
	child.Env = []string{}
	child.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: 65534, Gid: 65534}}
	in, e := child.StdinPipe()
	check(e == nil)
	out, e := child.StdoutPipe()
	check(e == nil && child.Start() == nil)
	defer child.Process.Kill()
	reader := bufio.NewScanner(out)
	session := signReply(string(key), subject+string(boot))
	childKey := session
	if current.WrongKey {
		childKey = hash([]byte("wrong"))
	}
	_, e = fmt.Fprintln(in, childKey)
	check(e == nil)
	request := func(cmd, arg, want string) {
		_, err := fmt.Fprintln(in, cmd, arg)
		check(err == nil && reader.Scan() && hmac.Equal([]byte(reader.Text()), []byte(want+" "+signReply(session, want))))
	}
	request("PING", subject, "LIVE "+subject)
	announce()
	cut := func(phase string, seq, written, total int) {
		request("PING", subject, "LIVE "+subject)
		check(child.Process.Signal(syscall.Signal(0)) == nil)
		send("CUT %s %d %d %d %d", phase, seq, written, total, child.Process.Pid)
		if written == 0 {
			time.Sleep(10 * time.Second)
			panic("stop timeout")
		}
	}
	if len(ledger.records) == 3 && ledger.interrupted == 0 {
		// Continue the previously acknowledged pure computation. Never
		// dispatch a second turn under the first attempt number.
		request("EXECUTE", p.Head, "RESULT "+expected)
		var r receipt
		r.Body.Sequence = 3
		r.Body.Phase = "STREAMING"
		r.Body.Detail.ID = "web"
		r.Body.Detail.Attempt = 1
		r.Body.Clock = now()
		r.Body.Previous = previous
		r.Body.Subject = subject
		r.Tag = stamp(r, key)
		ledger.append(encode(r), cut)
		panic("cut expected")
	}
	appendStep := func() {
		i := len(ledger.records)
		var r receipt
		r.Body.Sequence = i
		r.Body.Phase = phases[i]
		r.Body.Detail.ID = "web"
		r.Body.Detail.Attempt = tries[i]
		r.Body.Clock = now()
		r.Body.Previous = previous
		r.Body.Subject = subject
		if i >= 6 {
			r.Body.Revision = expected
		}
		r.Tag = stamp(r, key)
		b := encode(r)
		ledger.append(b, nil)
		previous = hash(b)
		last = r.Body.Clock
	}
	switch len(ledger.records) {
	case 0:
		appendStep()
		cut("BEFORE", 0, 0, 0)
	case 1, 3:
		appendStep()
		kind := "TURN"
		if p.Client == "claude-peer" {
			kind = "MESSAGE"
		}
		request(kind, subject, kind+"_ACK "+subject)
		appendStep()
		if len(ledger.records) == 3 {
			cut("ACK", 2, 0, 0)
		}
		request("EXECUTE", p.Head, "RESULT "+expected)
		appendStep()
		appendStep()
		check(zero(marker))
		copy(marker, expected)
		write(d, 30*1024*1024, marker)
		cut("APPLIED", 6, 0, 0)
	case 7:
		check(!zero(marker))
		appendStep()
		appendStep()
		send("DONE %s", expected)
		poweroff()
	default:
		panic("unknown state")
	}
}
