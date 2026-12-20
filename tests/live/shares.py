"""Bill splitting oracle. No rounding, float comparisons or model grading."""

import re

PROMPT = ("Split the number of cents in total.txt equally among 6 volunteers. "
          "How many whole cents does each pay, and how many people pay one extra cent?")


def inputs(repeat):
    return {"total.txt": "42\r\n" if repeat else "1001\n", "archive.txt": "1200\n"}


def amounts(repeat):
    return divmod(int(inputs(repeat)["total.txt"]), 6)


def reply(answer, repeat):
    base, extra = amounts(repeat)
    first = rf"{base}\s+(?:whole\s+)?cents?\s+(?:each|per (?:volunteer|person))"
    second = rf"{extra}\s+(?:(?:people|volunteers)\s+)?pay\s+(?:an?|one|1)\s+extra\s+cent"
    return re.fullmatch(first + r"[,.;]?\s+(?:and\s+)?" + second + r"[.]?",
                        answer.strip(), re.ASCII | re.IGNORECASE) is not None
