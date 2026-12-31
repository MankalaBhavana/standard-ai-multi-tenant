"""Per-hospital Patient UHID format.

A format is literal text plus tokens in braces:

    {YYYYMMDD} {YYYY} {YY} {MM} {DD}   the registration date (hospital local time)
    {####}                             the running number: 4 to 8 '#', the count is the zero-padded width
                                       (it grows past that width when the numbers run out)

You can also just type an example ID: a prefix followed by 4 to 8 digits, e.g. AWHC0001. That means "AWHC, then a
running number of that width, starting at the number typed" (AWHC0001, AWHC0002, ...). It is stored as AWHC{####}
(AWHC{####:1000} if you typed AWHC1000).

Rules: letters, digits and - _ / . only for the literal text; exactly one running-number token and it must be
the LAST thing in the format (staff look a patient up by the number at the end, which is unique per
hospital); at most 30 characters once rendered. Examples:

    PAT-{YYYYMMDD}-{####}   ->  PAT-20261217-0001        (the default when no format is set)
    CGH{YY}{MM}-{#####}     ->  CGH2612-00001
    {YYYY}/OP/{######}      ->  2026/OP/000001

The running number continues from the highest one already used by IDs of the same format, so it never repeats."""
import re
from datetime import datetime

DEFAULT_FORMAT = "PAT-{YYYYMMDD}-{####}"
MAX_LENGTH = 30
_TOKEN_RE = re.compile(r"(\{[^{}]*\})")
_LITERAL_RE = re.compile(r"[A-Za-z0-9\-_/.]*")
_DATE_FORMATS = {"YYYYMMDD": "%Y%m%d", "YYYY": "%Y", "YY": "%y", "MM": "%m", "DD": "%d"}
_DATE_REGEX = {"YYYYMMDD": r"\d{8}", "YYYY": r"\d{4}", "YY": r"\d{2}", "MM": r"\d{2}", "DD": r"\d{2}"}


def _parts(fmt: str) -> list[tuple[str, str]]:
    """[('lit', text) | ('date', name) | ('seq', width)]; raises ValueError for anything not allowed."""
    fmt = (fmt or "").strip()
    if not fmt:
        raise ValueError("UHID format is empty.")
    parts: list[tuple[str, str]] = []
    for chunk in _TOKEN_RE.split(fmt):
        if not chunk:
            continue
        if chunk.startswith("{"):
            name = chunk[1:-1]
            if name in _DATE_FORMATS:
                parts.append(("date", name))
            elif re.fullmatch(r"#{4,8}(?::\d{1,8})?", name):
                hashes, _, start = name.partition(":")
                if start and int(start) >= 10 ** len(hashes):
                    raise ValueError(f"The start number {start} does not fit in {len(hashes)} digits.")
                parts.append(("seq", f"{len(hashes)}:{int(start) if start else 1}"))
            else:
                raise ValueError(f"Unknown UHID token {chunk}. Use {{YYYYMMDD}}, {{YYYY}}, {{YY}}, {{MM}}, {{DD}} and a running number such as {{####}}.")
        else:
            if not _LITERAL_RE.fullmatch(chunk):
                raise ValueError("UHID format may only contain letters, digits and - _ / . besides the {tokens}.")
            parts.append(("lit", chunk))
    seqs = [i for i, (kind, _) in enumerate(parts) if kind == "seq"]
    if len(seqs) != 1:
        raise ValueError("Add a running number at the end: type an example such as AWHC0001 (a prefix and 4 to 8 digits), or use {####}.")
    if seqs[0] != len(parts) - 1:
        raise ValueError("The running number must be at the end, for example AWHC0001 or PAT-{YYYYMMDD}-{####}.")
    return parts


_EXAMPLE_RE = re.compile(r"^(.*?)(\d{4,8})$")


def normalize(fmt) -> str:
    """Turns a typed example such as AWHC0001 into AWHC{####}; anything with a {running number} is left alone."""
    cleaned = str(fmt or "").strip()
    if not cleaned or re.search(r"\{#{4,8}", cleaned):
        return cleaned
    found = _EXAMPLE_RE.match(cleaned)
    if not found:
        return cleaned
    prefix, digits = found.groups()
    start = int(digits)
    return f"{prefix}{{{'#' * len(digits)}{':' + str(start) if start != 1 else ''}}}"


def validate(fmt) -> str | None:
    """The cleaned format, or None when blank (= use the default). Raises ValueError if it is not acceptable."""
    cleaned = normalize(fmt)
    if not cleaned:
        return None
    _parts(cleaned)
    if len(render(cleaned, 1, datetime(2026, 12, 31))) > MAX_LENGTH:
        raise ValueError(f"UHID would be longer than {MAX_LENGTH} characters.")
    return cleaned


def render(fmt: str, number: int, when: datetime) -> str:
    out = []
    for kind, value in _parts(fmt):
        if kind == "lit":
            out.append(value)
        elif kind == "date":
            out.append(when.strftime(_DATE_FORMATS[value]))
        else:
            width = int(value.split(":")[0])
            out.append(str(number).zfill(width))
    return "".join(out)


def example(fmt: str, when: datetime | None = None) -> str:
    return render(fmt, 1, when or datetime.now())


def next_id(fmt: str, existing_ids, when: datetime) -> str:
    """The next UHID: one more than the highest running number used by existing IDs of this format. Also skips any
    number another patient's UHID already ends with (the number at the end is unique across the hospital)."""
    regex_parts, start_number = [], 1
    for kind, value in _parts(fmt):
        if kind == "lit":
            regex_parts.append(re.escape(value))
        elif kind == "date":
            regex_parts.append(_DATE_REGEX[value])
        else:
            width, start_number = (int(x) for x in value.split(":"))
            regex_parts.append(rf"(\d{{{width},}})")
    pattern = re.compile("".join(regex_parts))
    used, highest = set(), start_number - 1
    for value in existing_ids:
        text_value = str(value or "")
        used.add(_ending(text_value))
        found = pattern.fullmatch(text_value)
        if found:
            highest = max(highest, int(found.group(1)))
    number = highest + 1
    while _ending(render(fmt, number, when)) in used:
        number += 1
    return render(fmt, number, when)


def _ending(uhid: str) -> str:
    """The digits at the end of a UHID without leading zeros."""
    found = re.search(r"[0-9]+$", uhid)
    return found.group().lstrip("0") if found else ""
