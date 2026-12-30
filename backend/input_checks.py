"""Type checks for values read from free-form JSON bodies, so bad input is a 400 naming the field, not a 500."""
from fastapi import HTTPException


def _refuse(message: str):
    raise HTTPException(status_code=400, detail=message)


def text_value(value, field: str) -> str:
    """A string; '' when not given."""
    if value is None:
        return ""
    if not isinstance(value, str):
        _refuse(f"{field} must be text.")
    return value


def whole_number(value, field: str) -> int:
    """A required whole number (digits as text are accepted)."""
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        _refuse(f"{field} is required and must be a whole number.")


def object_list(value, field: str) -> list:
    """A list of JSON objects; [] when not given."""
    if value is None or value == "":
        return []
    if not isinstance(value, list) or not all(isinstance(item, dict) for item in value):
        _refuse(f"{field} must be a list of entries.")
    return value
