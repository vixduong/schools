"""Puts limits on itself and becomes the program it is given (`programs.run`): what the kernel
holds, it holds also when the worker that would have stopped the program has died."""

import os
import resource
import sys

seconds, size, memory = map(int, sys.argv[1:4])
resource.setrlimit(resource.RLIMIT_CPU, (seconds, seconds + 1))
resource.setrlimit(resource.RLIMIT_FSIZE, (size, size))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
if memory and sys.platform == "linux":  # macOS refuses this one
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
os.execv(sys.argv[4], sys.argv[4:])
