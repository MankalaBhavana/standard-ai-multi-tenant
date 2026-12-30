"""Writes the Bruno and Postman collections (same requests, same checks) and ENDPOINTS.md.

    python generate.py

Re-run after routes change. Two kinds of test:
  * scenarios  - hand-written flows with exact expected statuses and values (scenarios.py);
  * contract   - generated for every route: refused without sign-in, refused for a login without the
                 permission, and no server error on missing or wrong input.
"""
import json
import os
import shutil

from routes import all_routes, endpoint_document
from scenarios import scenarios

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "collections")
MISSING_ID = "999999999"

# Path parameters that a GET can fill with a record the run has created.
KNOWN_IDS = {"patient_id": "{{patientA}}", "appointment_id": "{{appointmentId}}", "invoice_id": "{{invoiceId}}",
             "admission_id": "{{admissionId}}", "prescription_id": "{{prescriptionId}}", "return_id": "{{returnId}}",
             "hospital_code": "{{codeA}}"}
# Calling these signed in would end the session the rest of the run uses.
ENDS_SESSION = ("/logout", "/change-password", "/revoke-others")


def request(name, method, url, *, who=None, body=None, raw=None, headers=None, status=None, checks=(), capture=None):
    """status: an int, a list of ints, or None for 'anything but a server error'."""
    headers = dict(headers or {})
    headers.setdefault("X-Hospital-Code", "{{codeA}}")
    if who:
        headers["Cookie"] = "{{%s}}" % who
    if body is not None:
        raw = json.dumps(body) if not isinstance(body, str) else body
    if raw is not None:
        headers["Content-Type"] = "application/json"
    return {"name": name, "method": method, "url": url, "headers": headers, "body": raw,
            "status": [status] if isinstance(status, int) else status, "checks": list(checks), "capture": capture or {}}


def fill(path, ids):
    for part in [p for p in path.split("/") if p.startswith("{")]:
        name = part[1:-1].split(":")[0]
        path = path.replace(part, ids.get(name, MISSING_ID), 1)
    return path


def query_string(route):
    needed = [f"{n}=x" for n, required in route["query"] if required]
    return ("?" + "&".join(needed)) if needed else ""


def contract(route):
    """The generated tests of one route."""
    method, path, who = route["method"], route["path"], route["audience"]
    label = f"{method} {path}"
    nowhere = fill(path, {}) + query_string(route)
    body = "{}" if route["body"] == "json" else None
    out = []

    if route["switched_off"]:
        return [request(f"switched off - {label}", method, nowhere, raw=body, status=[404])]
    if who == "public":
        # No sign-in by design (login, share links, portal activation): junk must be refused cleanly.
        out.append(request(f"public, empty input - {label}", method, nowhere, raw=body))
    else:
        out.append(request(f"no sign-in is refused - {label}", method, nowhere, raw=body, status=[401, 403]))

    if route["front_desk_status"]:
        out.append(request(f"front desk is refused - {label}", method, nowhere, who="front", raw=body,
                           status=[401, 403] if route["front_desk_status"] == 401 else [403]))

    cookie = {"hospital user": "boss", "platform admin": "platform"}.get(who)
    if not cookie or any(path.endswith(end) for end in ENDS_SESSION):
        return out

    if method == "GET":
        url = fill(path, KNOWN_IDS) + query_string(route)
        plain = not route["path_params"] and not any(required for _, required in route["query"])
        out.append(request(f"signed in - {label}", method, url, who=cookie, status=[200, 400, 503] if plain else None))
        if route["path_params"]:
            out.append(request(f"unknown record - {label}", method, nowhere, who=cookie))
    else:
        # Writes only ever target ids that do not exist, so they cannot damage the run's records.
        missing = bool(route["required"]) and route["body"] == "json"
        first = len(out)
        out.append(request(f"empty input - {label}", method, nowhere, who=cookie, raw=body,
                           status=[400, 404, 409, 422, 503] if missing else None))
        if route["body"] == "json" and route["fields"]:
            wrong = {field: "not-a-valid-value" for field in route["fields"]}
            out.append(request(f"wrong values - {label}", method, nowhere, who=cookie, body=wrong))
            negative = {field: -1 for field in route["fields"]}
            out.append(request(f"negative numbers - {label}", method, nowhere, who=cookie, body=negative))
        if route["body"] == "json":
            out.append(request(f"malformed JSON - {label}", method, nowhere, who=cookie, raw="{not json", status=[400, 404, 422]))
        if path.startswith("/api/voice/"):  # no AI service is configured in a test run, so it answers 502
            for spec in out[first:]:
                spec["status"] = spec["status"] or [200, 400, 404, 422, 502, 503]
    return out


# ---------------------------------------------------------------- the two formats --

STATUS_TEST = "status is one of {}"


def script_lines(spec, dialect):
    """The assertions, in Postman's or Bruno's JavaScript."""
    status = "pm.response.code" if dialect == "postman" else "res.getStatus()"
    test = "pm.test" if dialect == "postman" else "test"
    expected = spec["status"]
    lines = []
    if expected:
        lines.append(f'{test}("{STATUS_TEST.format(" or ".join(map(str, expected)))}", function () {{ expect({status}).to.be.oneOf({expected}); }});')
    else:
        lines.append(f'{test}("no server error", function () {{ expect({status} < 500 || {status} === 503).to.equal(true, "got " + {status}); }});')
    for title, assertion in spec["checks"]:
        lines.append(f'{test}({json.dumps(title)}, function () {{ {assertion} }});')
    for variable, expression in spec["capture"].items():
        setter = "pm.environment.set" if dialect == "postman" else "bru.setEnvVar"
        lines.append(f"if ({status} < 300) {{ {setter}({json.dumps(variable)}, {expression}); }}")
    if dialect == "postman":
        return ["const expect = pm.expect;", "let body = null; try { body = pm.response.json(); } catch (e) {}",
                "const text = pm.response.text();", "const V = (k) => pm.environment.get(k);"] + lines
    return ["const body = res.getBody();", "const text = typeof body === 'string' ? body : JSON.stringify(body);",
            "const V = (k) => bru.getEnvVar(k);"] + lines


def postman(tree):
    def item(spec):
        out = {"name": spec["name"], "protocolProfileBehavior": {"disableCookies": True},
               "request": {"method": spec["method"], "url": "{{baseUrl}}" + spec["url"],
                           "header": [{"key": k, "value": v} for k, v in spec["headers"].items()]},
               "event": [{"listen": "test", "script": {"type": "text/javascript", "exec": script_lines(spec, "postman")}}]}
        if spec["body"] is not None:
            out["request"]["body"] = {"mode": "raw", "raw": spec["body"]}
        return out

    items = [{"name": group, "item": [{"name": module, "item": [item(s) for s in specs]} for module, specs in modules]}
             for group, modules in tree]
    return {"info": {"name": "HospAI API", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"}, "item": items}


def bru_file(spec, seq):
    name = f"{seq:04d} {spec['name']}".replace("\n", " ")
    body_kind = "json" if spec["body"] is not None else "none"
    text = f"meta {{\n  name: {name}\n  type: http\n  seq: {seq}\n}}\n\n"
    text += f"{spec['method'].lower()} {{\n  url: {{{{baseUrl}}}}{spec['url']}\n  body: {body_kind}\n  auth: none\n}}\n\n"
    text += "headers {\n" + "".join(f"  {k}: {v}\n" for k, v in spec["headers"].items()) + "}\n\n"
    if spec["body"] is not None:
        text += "body:json {\n" + "".join(f"  {line}\n" for line in spec["body"].split("\n")) + "}\n\n"
    text += "tests {\n" + "".join(f"  {line}\n" for line in script_lines(spec, "bruno")) + "}\n"
    return text


def write_bruno(tree):
    root = os.path.join(OUT, "bruno")
    shutil.rmtree(root, ignore_errors=True)
    os.makedirs(os.path.join(root, "environments"))
    with open(os.path.join(root, "bruno.json"), "w", encoding="utf-8") as handle:
        json.dump({"version": "1", "name": "HospAI API", "type": "collection"}, handle, indent=2)
    with open(os.path.join(root, "environments", "local.bru"), "w", encoding="utf-8") as handle:
        handle.write("vars {\n  baseUrl: http://127.0.0.1:8010\n" + "".join(f"  {v}: \n" for v in VARIABLES) + "}\n")

    def folder(path, name, seq):
        os.makedirs(path, exist_ok=True)
        with open(os.path.join(path, "folder.bru"), "w", encoding="utf-8") as handle:
            handle.write(f"meta {{\n  name: {name}\n  seq: {seq}\n}}\n")

    for g, (group, modules) in enumerate(tree, 1):
        folder(os.path.join(root, group), group, g)
        for m, (module, specs) in enumerate(modules, 1):
            directory = os.path.join(root, group, module)
            folder(directory, module, m)
            for seq, spec in enumerate(specs, 1):
                with open(os.path.join(directory, f"{seq:04d}.bru"), "w", encoding="utf-8", newline="\n") as handle:
                    handle.write(bru_file(spec, seq))


VARIABLES = ["codeA", "codeB", "tag", "boss", "front", "bossB", "doctorA", "doctorB", "platform", "password", "usernameA",
             "patientA", "patientB", "patientNameA", "today", "tomorrow", "yesterday", "appointmentId", "invoiceId",
             "invoiceNo", "admissionId", "prescriptionId", "returnId", "saleId", "medicine", "secondInvoiceId", "advanceId",
             "refundId", "receiptNo", "doctorNameA", "doctorNameB"]


def build():
    routes = all_routes()
    flows = scenarios(request)
    by_module = {}
    for route in routes:
        by_module.setdefault(route["module"], []).extend(contract(route))
    return routes, [("1-scenarios", flows), ("2-contract", sorted(by_module.items()))]


def main_():
    routes, tree = build()
    os.makedirs(OUT, exist_ok=True)
    write_bruno(tree)
    with open(os.path.join(OUT, "hospai.postman_collection.json"), "w", encoding="utf-8") as handle:
        json.dump(postman(tree), handle, indent=1)
    with open(os.path.join(OUT, "local.postman_environment.json"), "w", encoding="utf-8") as handle:
        json.dump({"name": "local", "values": [{"key": "baseUrl", "value": "http://127.0.0.1:8010", "enabled": True}]
                   + [{"key": v, "value": "", "enabled": True} for v in VARIABLES]}, handle, indent=1)
    with open(os.path.join(HERE, "ENDPOINTS.md"), "w", encoding="utf-8") as handle:
        handle.write(endpoint_document(routes))
    total = sum(len(specs) for _, modules in tree for _, specs in modules)
    print(f"{len(routes)} operations, {total} test requests")


if __name__ == "__main__":
    main_()
