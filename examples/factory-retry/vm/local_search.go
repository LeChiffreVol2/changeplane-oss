//go:build ignore

// Host-only adapter for the existing bounded search. No guest or controller.
package main

import (
	"fmt"
	"os"
	"strconv"
)

func main() {
	check(len(os.Args) == 2)
	hint, err := strconv.Atoi(os.Args[1])
	check(err == nil)
	fmt.Println(string(encoded(search(retryTask("synthetic"), hint, nil))))
}
