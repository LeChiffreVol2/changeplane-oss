//go:build linux

package main

import (
	"fmt"
	"syscall"
	"time"
	"unsafe"
)

func raw(fd uintptr) {
	var term syscall.Termios
	ioctl := func(op uintptr) {
		_, _, err := syscall.Syscall(syscall.SYS_IOCTL, fd, op, uintptr(unsafe.Pointer(&term)))
		check(err == 0)
	}
	ioctl(syscall.TCGETS)
	term.Iflag = 0
	term.Oflag = 0
	term.Lflag = 0
	term.Cc[syscall.VMIN] = 1
	term.Cc[syscall.VTIME] = 0
	ioctl(syscall.TCSETS)
}
func send(format string, a ...any) {
	_, err := fmt.Printf("CP "+format+"\n", a...)
	check(err == nil)
}
func poweroff() {
	time.Sleep(150 * time.Millisecond)
	syscall.Reboot(syscall.LINUX_REBOOT_CMD_POWER_OFF)
	select {}
}
