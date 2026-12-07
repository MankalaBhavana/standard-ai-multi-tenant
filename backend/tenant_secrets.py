"""Encryption for secrets kept in the control database (per-hospital database passwords, backups).

The key comes from HOSPITAL_SECRET_KEY (a Fernet key: python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())").
If it is not set, a key is generated once into backend/.hospital_secret.key (git-ignored, owner-only) so a
development install keeps working; production must set HOSPITAL_SECRET_KEY and keep it OUT of the database
and out of version control. Losing the key makes stored passwords and encrypted backups unreadable."""
import logging
import os

from cryptography.fernet import Fernet, InvalidToken

logger = logging.getLogger(__name__)
_KEY_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".hospital_secret.key")
_fernet = None


def _load() -> Fernet:
    global _fernet
    if _fernet is not None:
        return _fernet
    key = (os.getenv("HOSPITAL_SECRET_KEY") or "").strip()
    if not key:
        if os.path.exists(_KEY_FILE):
            key = open(_KEY_FILE, "r", encoding="utf-8").read().strip()
        else:
            key = Fernet.generate_key().decode()
            with open(_KEY_FILE, "w", encoding="utf-8") as handle:
                handle.write(key)
            try:
                os.chmod(_KEY_FILE, 0o600)
            except OSError:
                pass
            logger.warning("[secrets] HOSPITAL_SECRET_KEY is not set; generated %s. Set HOSPITAL_SECRET_KEY in production.", _KEY_FILE)
    _fernet = Fernet(key.encode())
    return _fernet


def encrypt(value: str) -> str:
    return _load().encrypt(value.encode()).decode()


def decrypt(token: str) -> str:
    try:
        return _load().decrypt(token.encode()).decode()
    except InvalidToken as exc:
        raise RuntimeError("Cannot decrypt a stored secret: HOSPITAL_SECRET_KEY changed or is missing") from exc


def encrypt_bytes(data: bytes) -> bytes:
    return _load().encrypt(data)


def decrypt_bytes(data: bytes) -> bytes:
    try:
        return _load().decrypt(data)
    except InvalidToken as exc:
        raise RuntimeError("Cannot decrypt the backup: wrong HOSPITAL_SECRET_KEY") from exc
