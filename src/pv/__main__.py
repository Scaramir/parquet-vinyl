"""Allow running as ``python -m pv``."""

import sys

from .cli import main

if __name__ == "__main__":
    sys.exit(main())