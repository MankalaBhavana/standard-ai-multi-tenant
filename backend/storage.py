import os
import posixpath
import re
from datetime import datetime, timezone
from urllib.parse import unquote, urlparse

from dotenv import load_dotenv
from werkzeug.utils import secure_filename

try:
    import boto3
except Exception:  # pragma: no cover - dependency guard
    boto3 = None


BACKEND_DIR = os.path.abspath(os.path.dirname(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(BACKEND_DIR, ".."))
load_dotenv(os.path.join(PROJECT_ROOT, ".env"), override=False)
load_dotenv(os.path.join(BACKEND_DIR, ".env"), override=False)

BUCKET_URL = (os.getenv("BUCKET_URL") or "").strip()


_NAMESPACE_RE = re.compile(r"(?:^|[/\\])h(\d+)(?:[/\\])")


def namespace(hospital_id) -> str:
    """Every hospital's files live under their own folder/prefix: h<ID>/<doc type>/..."""
    return f"h{int(hospital_id)}"


def _owned_by(storage_path: str, hospital_id) -> bool:
    """A stored path may be read/deleted only by the hospital whose namespace it is in. Files written before
    namespaces existed carry none; those are reachable only through a database row of the hospital that
    owns them (its own database), so they stay readable until moved by `tenant_provision.namespace_files`."""
    match = _NAMESPACE_RE.search(storage_path or "")
    return True if match is None else int(match.group(1)) == int(hospital_id)


def _safe_part(value: str, fallback: str) -> str:
    return secure_filename(value or "") or fallback


def _timestamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")


def _normalize_s3_parts(storage_path: str):
    parsed = urlparse(storage_path)
    if parsed.scheme != "s3":
        return None, None
    bucket = parsed.netloc
    key = parsed.path.lstrip("/")
    return bucket, key


class ObjectStorage:
    def __init__(self):
        self.bucket = None
        self.prefix = ""
        self.client = None
        self.local_base = os.path.join(BACKEND_DIR, "uploads")

        # Local development should work even when object storage is not configured.
        # If BUCKET_URL is blank, uploaded files are stored under backend/uploads/.
        if not BUCKET_URL:
            os.makedirs(self.local_base, exist_ok=True)
            return

        if boto3 is None:
            raise RuntimeError("boto3 is required for BUCKET_URL storage.")

        parsed = urlparse(BUCKET_URL)
        access_key = os.getenv("AWS_ACCESS_KEY_ID")
        secret_key = os.getenv("AWS_SECRET_ACCESS_KEY")
        region = os.getenv("AWS_REGION", "us-east-1")
        endpoint_url = os.getenv("S3_ENDPOINT_URL")
        bucket_from_env = (
            os.getenv("BUCKET_NAME")
            or os.getenv("S3_BUCKET")
            or os.getenv("S3_BUCKET_NAME")
            or os.getenv("AWS_S3_BUCKET")
        )

        if parsed.scheme == "s3":
            self.bucket = parsed.netloc
            self.prefix = parsed.path.strip("/")
        elif parsed.scheme in ("http", "https"):
            path_parts = [part for part in parsed.path.split("/") if part]
            host = parsed.hostname or ""
            host_parts = host.split(".") if host else []

            if path_parts:
                # Path-style URL: https://endpoint/<bucket>/<optional-prefix>
                self.bucket = path_parts[0]
                self.prefix = "/".join(path_parts[1:])
                endpoint_url = endpoint_url or f"{parsed.scheme}://{host}"
                if parsed.port:
                    endpoint_url = f"{endpoint_url}:{parsed.port}"
            elif bucket_from_env:
                # Endpoint-only URL with explicit bucket in env.
                self.bucket = bucket_from_env
                self.prefix = ""
                endpoint_url = endpoint_url or f"{parsed.scheme}://{host}"
                if parsed.port:
                    endpoint_url = f"{endpoint_url}:{parsed.port}"
            elif (
                os.getenv("S3_VIRTUAL_HOSTED", "").strip().lower() == "true"
                and len(host_parts) >= 3
                and host_parts[0] not in {"s3", "storage", "minio"}
            ):
                # Virtual-host style URL: https://<bucket>.<endpoint>
                self.bucket = host_parts[0]
                self.prefix = ""
                endpoint_host = ".".join(host_parts[1:])
                endpoint_url = endpoint_url or f"{parsed.scheme}://{endpoint_host}"
                if parsed.port:
                    endpoint_url = f"{endpoint_url}:{parsed.port}"
            else:
                raise ValueError(
                    "BUCKET_URL is missing bucket information. Use one of: "
                    "s3://<bucket>/<prefix>, https://<endpoint>/<bucket>/<prefix>, "
                    "or set BUCKET_NAME/S3_BUCKET with endpoint-style BUCKET_URL."
                )

            if parsed.username:
                access_key = access_key or unquote(parsed.username)
            if parsed.password:
                secret_key = secret_key or unquote(parsed.password)
        else:
            raise ValueError("BUCKET_URL must use s3://, http://, or https://")

        self.client = boto3.client(
            "s3",
            endpoint_url=endpoint_url,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            region_name=region,
        )

    def _compose_key(self, hospital_id, doc_type: str, file_name: str) -> str:
        safe_name = secure_filename(file_name or "") or "document.bin"
        key = posixpath.join(namespace(hospital_id), _safe_part(doc_type, "document"), f"{_timestamp()}_{safe_name}")
        if self.prefix:
            return posixpath.join(self.prefix, key)
        return key

    def store(self, hospital_id, doc_type: str, file_name: str, data: bytes, mime_type: str | None = None) -> str:
        if hospital_id is None:
            raise ValueError("A hospital is required to store a file")
        key = self._compose_key(hospital_id, doc_type, file_name)
        args = {"Bucket": self.bucket, "Key": key, "Body": data}
        if mime_type:
            args["ContentType"] = mime_type
        try:
            self.client.put_object(**args)
            return f"s3://{self.bucket}/{key}"
        except Exception:
            # Keep uploads working in local/dev/test even when remote object storage is unreachable.
            folder = os.path.join(self.local_base, namespace(hospital_id), _safe_part(doc_type, "document"))
            os.makedirs(folder, exist_ok=True)
            safe_name = secure_filename(file_name or "") or "document.bin"
            local_name = f"{_timestamp()}_{safe_name}"
            file_path = os.path.join(folder, local_name)
            with open(file_path, "wb") as out:
                out.write(data)
            return file_path

    def read(self, storage_path: str, hospital_id=None):
        if not storage_path:
            return None
        if hospital_id is not None and not _owned_by(storage_path, hospital_id):
            return None  # another hospital's file
        if not storage_path.startswith("s3://"):
            try:
                if os.path.isfile(storage_path):
                    with open(storage_path, "rb") as source:
                        return source.read()
            except Exception:
                return None
            return None
        bucket, key = _normalize_s3_parts(storage_path)
        if not bucket or not key:
            return None
        try:
            obj = self.client.get_object(Bucket=bucket, Key=key)
            return obj["Body"].read()
        except Exception:
            return None

    def delete(self, storage_path: str, hospital_id=None):
        if not storage_path:
            return
        if hospital_id is not None and not _owned_by(storage_path, hospital_id):
            return  # never delete another hospital's file
        if not storage_path.startswith("s3://"):
            try:
                if os.path.isfile(storage_path):
                    os.remove(storage_path)
            except Exception:
                return
            return
        bucket, key = _normalize_s3_parts(storage_path)
        if not bucket or not key:
            return
        try:
            self.client.delete_object(Bucket=bucket, Key=key)
        except Exception:
            return
