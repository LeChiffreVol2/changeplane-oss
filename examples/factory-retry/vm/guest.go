//go:build linux

// PID 1 is the controller. Every invocation boots the same read-only
// executable. The hypervisor supplies no phase, job, cursor or resume flag.
package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

// Re-request only a missing serial response. Each boot owns exactly one
// private pipe and at most one model process. The other end caches its
// response, so a redelivery cannot consume a new attempt.
func modelReply(command string, replies <-chan string) string {
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	stop := time.NewTimer(80 * time.Second)
	defer stop.Stop()
	send(command)
	for {
		select {
		case msg, ok := <-replies:
			check(ok)
			if command == "NEXT" && msg == "PARTIAL" {
				continue
			}
			return msg
		case <-tick.C:
			send(command)
		case <-stop.C:
			panic("model timeout")
		}
	}
}

func runAgent(c *controller, step *string) {
	*step = "spawn"
	child := exec.Command("/init", "agent")
	child.Env = []string{}
	child.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: 65534, Gid: 65534}}
	input, err := child.StdinPipe()
	check(err == nil)
	output, err := child.StdoutPipe()
	check(err == nil)
	err = child.Start()
	if os.IsPermission(err) {
		*step = "executable"
	}
	check(err == nil)
	*step = "handshake"
	defer child.Process.Kill()
	peer := bufio.NewScanner(output)
	writeLine := func(line string) { _, err := fmt.Fprintln(input, line); check(err == nil) }
	receive := func() string { check(peer.Scan()); return peer.Text() }
	writeLine(string(encoded(assignment{c.job, c.launch.Model})))
	check(receive() == "ACK "+c.job.Request+" "+c.job.Checkpoint)
	writeLine("START")
	*step = "progress"
	cut := func(phase string, seq, n, total int) {
		*step = "challenge"
		var nonce [16]byte
		_, err := rand.Read(nonce[:])
		check(err == nil)
		challenge := fmt.Sprintf("%x", nonce)
		writeLine("PING " + challenge)
		check(receive() == "PONG "+challenge && child.Process.Signal(syscall.Signal(0)) == nil)
		send("CUT %s %d %d %d %d %d %s", phase, seq, n, total, os.Getpid(), child.Process.Pid, challenge)
	}
	var model chan string
	if c.launch.Model {
		check(receive() == "INFER")
		*step = "first-field"
		model = make(chan string)
		go func() {
			defer close(model)
			in := bufio.NewScanner(os.Stdin)
			in.Buffer(make([]byte, 128), 128)
			for in.Scan() {
				model <- in.Text()
			}
		}()
		check(modelReply("INFER", model) == "PARTIAL")
		writeLine("PARTIAL")
	}
	check(receive() == "PROGRESS")
	*step = "streaming"
	c.append("STREAMING", nil, cut)
	writeLine("CONTINUE")
	if model != nil {
		*step = "strategy"
		msg := modelReply("NEXT", model)
		var hint struct{ Hint int }
		decode([]byte(msg), &hint)
		check(hint.Hint >= 0 && hint.Hint < 16)
		writeLine(msg)
	}
	var answer proposal
	*step = "proposal"
	decode([]byte(receive()), &answer)
	c.append("GENERATED", &answer, cut)
	writeLine("DURABLE")
	check(input.Close() == nil && child.Wait() == nil)
}

func main() {
	if os.Getpid() != 1 {
		check(os.Getuid() == 65534 && len(os.Args) == 2 && os.Args[1] == "agent")
		_, err := os.Open("/dev/vda")
		check(os.IsPermission(err))
		agentLoop(os.Stdin, os.Stdout)
		return
	}
	step := "init"
	defer func() {
		if recover() != nil {
			send("HELD %s", step)
			poweroff()
		}
	}()
	check(syscall.Mount("proc", "/proc", "proc", 0, "") == nil)
	raw(0)
	id, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	check(err == nil)
	b, err := os.ReadFile("/pin")
	check(err == nil)
	var l launch
	decode(b, &l)
	d, err := os.OpenFile("/dev/vda", os.O_RDWR, 0)
	check(err == nil)
	step = "volume"
	header := read(d, 0, page)
	check(string(header[:8]) == magic && digest(header[8:40]) == l.Volume &&
		digest(header[:40]) == fmt.Sprintf("%x", header[40:72]) && zero(header[72:]))
	step = "verify"
	// A fresh virtual RTC may only present whole seconds. Let one tick
	// elapse before verification. Never adjust guest time or the deadline.
	time.Sleep(time.Second)
	c := openController(l, bytes.Clone(header[8:40]), d, func() int64 { return time.Now().UnixMilli() })
	send("BOOT %s %s %d %d %d %s %s %x", strings.TrimSpace(string(id)), c.last.Phase, len(c.log.records),
		c.log.interrupted, c.log.repaired, c.job.Request, c.job.Checkpoint, c.key[32:])
	step = "advance"
	c.advance(func(c *controller) { runAgent(c, &step); step = "advance" })
	send("SEALED %d %s %s", len(c.log.records), c.head, c.result.Combined)
	poweroff()
}
