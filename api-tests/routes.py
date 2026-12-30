"""The API as the code defines it: every route with who may call it, what it reads and which errors it raises.

Nothing is written by hand here; it is all taken from the FastAPI app in ../backend.
"""
import ast
import inspect
import os
import re
import sys
import textwrap

BACKEND = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend"))

# Importing the app must not touch any real database, so it gets an address nothing listens on.
os.environ["DATABASE_URL"] = "postgresql+psycopg2://nobody:nothing@127.0.0.1:1/route_listing_test"
os.environ["MIGRATION_DATABASE_URL"] = ""
sys.path.insert(0, BACKEND)

import main  # noqa: E402
import security  # noqa: E402
from deps import require_hospital_overview, require_permissions  # noqa: E402

# The low-privilege login the authorization tests use.
FRONT_DESK_MODULES = ["dashboard", "patients"]
FRONT_DESK = security.resolve_user_profile({"username": "front", "user_type": "normal", "role": "staff", "access_role": None,
                                            "module_access": FRONT_DESK_MODULES, "status": "active"})


def _contexts():
    for route in main.app.router.routes:
        nested = getattr(route, "effective_route_contexts", None)
        yield from (list(nested() if callable(nested) else nested) if nested is not None else [route])


def _dependencies(dependant, found):
    for dep in getattr(dependant, "dependencies", []) or []:
        found.append(dep.call)
        _dependencies(dep, found)
    return found


def _source_facts(endpoint):
    """Fields read from a free-form JSON body, fields required of it, and the statuses raised."""
    try:
        tree = ast.parse(textwrap.dedent(inspect.getsource(endpoint)))
    except (OSError, TypeError, SyntaxError):
        return [], [], []
    fields, required, statuses = set(), [], set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            name = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
            if (name == "get" and isinstance(node.func, ast.Attribute) and getattr(node.func.value, "id", "") == "payload"
                    and node.args and isinstance(node.args[0], ast.Constant)):
                fields.add(str(node.args[0].value))
            if name == "validate_required_fields" and len(node.args) > 1 and isinstance(node.args[1], ast.List):
                required = [e.value for e in node.args[1].elts if isinstance(e, ast.Constant)]
            if name == "HTTPException":
                code = next((k.value for k in node.keywords if k.arg == "status_code"), node.args[0] if node.args else None)
                if isinstance(code, ast.Constant):
                    statuses.add(code.value)
        if isinstance(node, ast.Subscript) and getattr(node.value, "id", "") == "payload" and isinstance(node.slice, ast.Constant):
            fields.add(str(node.slice.value))
    return sorted(fields | set(required)), required, sorted(statuses)


def _audience(calls):
    """(who the route is for, required permissions, extra rule)."""
    names = {getattr(c, "__name__", type(c).__name__) for c in calls}
    permissions, rule = [], None
    for call in calls:
        if isinstance(call, require_permissions):
            permissions += list(call.required_permissions)
        if isinstance(call, require_hospital_overview):
            rule = "hospital overview (Admin, Super Admin or Analysis access)"
            permissions += list(call.base.required_permissions)
    if "require_hospital_super_admin" in names:
        rule = "hospital Super Admin"
    if names & {"require_platform_admin", "require_platform_root"}:
        return "platform admin", permissions, "root platform admin" if "require_platform_root" in names else None
    if "require_org_admin" in names:
        return "organization admin", permissions, rule
    if names & {"current_patient", "ready_patient"}:
        return "patient portal", permissions, rule
    if permissions or rule or "get_current_user" in names:
        return "hospital user", sorted(set(permissions)), rule
    return "public", [], rule


def all_routes():
    seen, out = set(), []
    schema = main.app.openapi()
    for context in _contexts():
        path, endpoint = getattr(context, "path", ""), getattr(context, "endpoint", None)
        if endpoint is None or "{full_path" in path:
            continue
        for method in sorted(getattr(context, "methods", []) or []):
            if method in ("HEAD", "OPTIONS") or (method, path) in seen:
                continue
            seen.add((method, path))
            calls = _dependencies(getattr(context, "dependant", None), [])
            audience, permissions, rule = _audience(calls)
            operation = schema["paths"].get(path, {}).get(method.lower(), {})
            body_type = None
            for kind, media in operation.get("requestBody", {}).get("content", {}).items():
                ref = media.get("schema", {}).get("$ref", "")
                body_type = "multipart" if "multipart" in kind else "json"
                model = schema.get("components", {}).get("schemas", {}).get(ref.rsplit("/", 1)[-1], {})
            fields, required, raised = _source_facts(endpoint)
            if body_type == "json" and operation.get("requestBody"):
                ref = operation["requestBody"]["content"].get("application/json", {}).get("schema", {}).get("$ref")
                if ref:
                    model = schema["components"]["schemas"][ref.rsplit("/", 1)[-1]]
                    fields = sorted(set(fields) | set(model.get("properties", {})))
                    required = sorted(set(required) | set(model.get("required", [])))
            params = operation.get("parameters", [])
            forbidden = None
            if audience == "hospital user":
                allowed = set(permissions) <= security.resolve_user_permissions(FRONT_DESK)
                if rule or not allowed:
                    forbidden = 403
            elif audience in ("platform admin", "organization admin", "patient portal"):
                forbidden = 401
            tags = operation.get("tags") or []
            module = tags[0] if tags else "system"
            out.append({
                "method": method, "path": path, "module": re.sub(r"[^a-z0-9\-]+", "-", module.lower()),
                "handler": f"{endpoint.__module__}.{endpoint.__name__}",
                "switched_off": any(getattr(c, "__name__", "") == "require_shared_accounts" for c in calls),
                "audience": audience, "permissions": permissions, "rule": rule, "front_desk_status": forbidden,
                "path_params": [p["name"] for p in params if p["in"] == "path"],
                "query": [(p["name"], bool(p.get("required"))) for p in params if p["in"] == "query"],
                "body": body_type, "fields": fields, "required": required, "raises": raised,
            })
    return sorted(out, key=lambda r: (r["module"], r["path"], r["method"]))


def endpoint_document(routes):
    lines = ["# API endpoints", "", f"{len(routes)} operations, generated from the source by `generate.py`. Do not edit by hand.", "",
             "`?` marks an optional query parameter. \"Errors\" lists the statuses the handler itself raises; sign-in (401) and "
             "permission (403) refusals come on top of them.", ""]
    for module in sorted({r["module"] for r in routes}):
        lines += [f"## {module}", "", "| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |", "|---|---|---|---|---|---|---|"]
        for r in (x for x in routes if x["module"] == module):
            needs = ", ".join(r["permissions"] + ([r["rule"]] if r["rule"] else [])
                              + (["off unless SHARED_ACCOUNTS=true"] if r["switched_off"] else [])) or "-"
            query = ", ".join(n if req else f"{n}?" for n, req in r["query"]) or "-"
            body = ", ".join(f"**{f}**" if f in r["required"] else f for f in r["fields"]) or ("file upload" if r["body"] == "multipart" else "-")
            lines.append(f"| {r['method']} | `{r['path']}` | {r['audience']} | {needs} | {query} | {body} | {', '.join(map(str, r['raises'])) or '-'} |")
        lines.append("")
    return "\n".join(lines)
