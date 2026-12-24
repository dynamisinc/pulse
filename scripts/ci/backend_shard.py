#!/usr/bin/env python3
"""Split the Pulse.WebApi.Tests classes across CI jobs, and check each job ran exactly its share.

The suite runs one test at a time (see src/Pulse.WebApi.Tests/AssemblyInfo.cs), so CI runs it as several
jobs, each with its own process and SQL Server. The split is worked out from the built test list, never from a
hand-kept list, so a new test class always lands in exactly one job.

  plan    reads the full test list, writes one job's `dotnet test --filter` and its expected tests
  verify  compares the job's .trx result file with the expected tests; any difference fails the job
"""

import argparse
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

TRX = "{http://microsoft.com/schemas/VisualStudio/TeamTest/2010}"


def class_of(test: str) -> str:
    return test.rpartition(".")[0]


def split(tests: set[str], shards: int) -> list[list[str]]:
    """Largest class first, each into the currently smallest job. Same test list in, same split out."""
    by_class: dict[str, int] = defaultdict(int)
    for test in tests:
        by_class[class_of(test)] += 1
    groups: list[list[str]] = [[] for _ in range(shards)]
    sizes = [0] * shards
    for name, size in sorted(by_class.items(), key=lambda item: (-item[1], item[0])):
        target = sizes.index(min(sizes))
        groups[target].append(name)
        sizes[target] += size
    return groups


def read_tests(path: Path) -> set[str]:
    return {line.strip() for line in path.read_text(encoding="utf-8-sig").splitlines() if line.strip()}


def plan(args: argparse.Namespace) -> int:
    tests = read_tests(args.tests)
    if not tests:
        print("::error::The test list is empty, so there is nothing to split.")
        return 1
    if not 1 <= args.shard <= args.of:
        print(f"::error::Shard {args.shard} of {args.of} does not exist.")
        return 1
    classes = set(split(tests, args.of)[args.shard - 1])
    if not classes:
        print(f"::error::Shard {args.shard} of {args.of} has no tests.")
        return 1
    expected = sorted(test for test in tests if class_of(test) in classes)
    args.filter.write_text("|".join(f"FullyQualifiedName~{name}." for name in sorted(classes)), encoding="utf-8")
    args.expected.write_text("\n".join(expected) + "\n", encoding="utf-8")
    print(f"Shard {args.shard} of {args.of}: {len(classes)} classes, {len(expected)} of {len(tests)} test methods.")
    return 0


def verify(args: argparse.Namespace) -> int:
    expected = read_tests(args.expected)
    root = ET.parse(args.trx).getroot()
    methods = {
        unit.get("id"): f"{method.get('className')}.{method.get('name')}"
        for unit in root.iter(f"{TRX}UnitTest")
        for method in unit.iter(f"{TRX}TestMethod")
    }
    ran = {methods[result.get("testId")] for result in root.iter(f"{TRX}UnitTestResult")}
    for label, tests in (("did not run", expected - ran), ("ran but belong to another shard", ran - expected)):
        if tests:
            print(f"::error::{len(tests)} test methods {label}, e.g. {', '.join(sorted(tests)[:5])}")
    if ran != expected:
        return 1
    print(f"All {len(ran)} test methods of this shard reported a result.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(required=True)
    p = commands.add_parser("plan")
    p.add_argument("--tests", type=Path, required=True)
    p.add_argument("--shard", type=int, required=True)
    p.add_argument("--of", type=int, required=True)
    p.add_argument("--filter", type=Path, required=True)
    p.add_argument("--expected", type=Path, required=True)
    p.set_defaults(run=plan)
    v = commands.add_parser("verify")
    v.add_argument("--expected", type=Path, required=True)
    v.add_argument("--trx", type=Path, required=True)
    v.set_defaults(run=verify)
    args = parser.parse_args()
    return args.run(args)


if __name__ == "__main__":
    sys.exit(main())
