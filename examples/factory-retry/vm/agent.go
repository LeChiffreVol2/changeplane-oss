// The guest agent proposes a program in the bounded Retry grammar. It gets
// the task and public traces over pipes, never a disk, Git ref or signing key.
package main

import (
	"bufio"
	"fmt"
	"io"
	"strings"
)

const (
	reuse = 1 << iota
	clearOnSuccess
	clearOnError
	deferred
)

type example struct {
	Events string
	Calls  int
}

type task struct {
	Request    string
	Checkpoint string
	Examples   []example
}

func retryTask(request string) task {
	examples := []example{{"pp", 1}, {"psp", 2}, {"pfp", 2}, {"ptp", 1}}
	return task{request, sumJSON(examples), examples}
}

// Press, success, failure and synchronous throw. Each counterexample
// eliminates a family of programs. Independent tests run on the actual
// JavaScript extracted from Git after the guest shuts down.
func calls(mask int, trace string) int {
	pending, count := false, 0
	for _, op := range trace {
		switch op {
		case 'p':
			if !pending || mask&reuse == 0 {
				count++
				pending = true
			}
		case 's':
			if mask&clearOnSuccess != 0 {
				pending = false
			}
		case 'f':
			if mask&clearOnError != 0 {
				pending = false
			}
		case 't':
			if mask&deferred == 0 {
				pending = false
			}
		default:
			panic("unknown trace")
		}
	}
	return count
}

func render(mask int) string {
	check(mask >= 0 && mask < 16)
	rhs := "request()"
	if mask&deferred != 0 {
		rhs = "Promise.resolve().then(request)"
	}
	switch mask & (clearOnSuccess | clearOnError) {
	case clearOnSuccess | clearOnError:
		rhs += ".finally(() => { pending = undefined; })"
	case clearOnSuccess:
		rhs += ".then(value => { pending = undefined; return value; })"
	case clearOnError:
		rhs += ".catch(error => { pending = undefined; throw error; })"
	}
	update := "pending = " + rhs + ";"
	if mask&reuse != 0 {
		update = "if (!pending) { " + update + " }"
	}
	return "export function makeRetry(request) { let pending; return function() { " + update + " return pending; }; }\n"
}

type proposal struct {
	Hint, Mask, Tried int
	Source            string
}

func search(job task, hint int, progress func()) proposal {
	check(hint >= 0 && hint < 16)
	tried := 0
	for delta := 0; delta < 16; delta++ {
		mask := hint ^ delta
		tried++
		valid := true
		for _, test := range job.Examples {
			if calls(mask, test.Events) != test.Calls {
				valid = false
				break
			}
		}
		if tried == 1 && progress != nil {
			progress()
		}
		if valid {
			return proposal{hint, mask, tried, render(mask)}
		}
	}
	panic("no matching program")
}

// The agent stays alive until its proposal is durable. A fresh challenge
// on the pipe proves a live peer after the partial disk write, before stop.
func agentLoop(input io.Reader, output io.Writer) {
	in := bufio.NewScanner(input)
	say := func(s string) { _, err := fmt.Fprintln(output, s); check(err == nil) }
	receive := func() string {
		for in.Scan() {
			if strings.HasPrefix(in.Text(), "PING ") {
				say("PONG " + in.Text()[5:])
			} else {
				return in.Text()
			}
		}
		panic("disconnected")
	}
	var job assignment
	decode([]byte(receive()), &job)
	check(job.Task.Checkpoint == sumJSON(job.Task.Examples) && len(job.Task.Examples) <= 16)
	say("ACK " + job.Task.Request + " " + job.Task.Checkpoint)
	check(receive() == "START")
	progress := func() { say("PROGRESS"); check(receive() == "CONTINUE") }
	hint := 0
	if job.Model {
		say("INFER")
		check(receive() == "PARTIAL")
		progress()
		var result struct{ Hint int }
		decode([]byte(receive()), &result)
		hint = result.Hint
		progress = nil
	}
	answer := search(job.Task, hint, progress)
	say(string(encoded(answer)))
	check(receive() == "DURABLE")
}

type assignment struct {
	Task  task
	Model bool
}
