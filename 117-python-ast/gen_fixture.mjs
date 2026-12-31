#!/usr/bin/env node
// Deterministic generator for _bench/117-python-ast/fixture.bin.
// Emits 30 realistic Python 3.11+ modules (~135-150 KiB), length-prefixed (u32 LE + UTF-8 bytes).
// Zero Math.random(), zero wall-clock reads — 100% bit-for-bit reproducible.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

function makeClientModule(k) {
  const port = 8000 + k * 17;
  const retries = 2 + (k % 4);
  const timeout = (1.5 + k * 0.25).toFixed(2);
  return `"""Async service client module variant ${k}.

Provides connection pooling, retry backoff, typed responses, and streaming helpers.
"""
from __future__ import annotations

import asyncio
import json
import math as m
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Callable, Optional
from ..common.errors import TransportError, TimeoutError as ClientTimeout

DEFAULT_HOST: str = "api-${k}.internal.local"
DEFAULT_PORT: int = ${port}
MAX_RETRIES: int = ${retries}
BASE_TIMEOUT: float = ${timeout}


@dataclass(frozen=True)
class EndpointConfig:
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    tls: bool = True
    headers: dict[str, str] = field(default_factory=dict)

    @property
    def base_url(self) -> str:
        scheme = "https" if self.tls else "http"
        return f"{scheme}://{self.host}:{self.port:04d}"


@dataclass
class ResponseEnvelope:
    status: int
    latency_ms: float
    payload: dict[str, Any]
    tags: tuple[str, ...] = ()

    def ok(self) -> bool:
        return 200 <= self.status < 300


class AsyncServiceClient:
    """High-throughput asynchronous HTTP client for shard ${k}."""

    def __init__(self, config: EndpointConfig, pool_size: int = ${8 + k * 2}) -> None:
        self.config: EndpointConfig = config
        self.pool_size: int = pool_size
        self._closed: bool = False
        self._inflight: int = 0
        self._metrics: dict[str, float] = {"requests": 0.0, "errors": 0.0}

    async def __aenter__(self) -> AsyncServiceClient:
        await self.warmup()
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.close()

    async def warmup(self) -> None:
        self._inflight = 0
        await asyncio.sleep(0.0)

    async def close(self) -> None:
        self._closed = True

    async def request(
        self,
        method: str,
        path: str,
        /,
        body: Optional[dict[str, Any]] = None,
        *,
        retries: int = MAX_RETRIES,
        timeout: float = BASE_TIMEOUT,
        **extra_headers: str,
    ) -> ResponseEnvelope:
        if self._closed:
            raise TransportError("client already closed")
        url = f"{self.config.base_url}/{path.lstrip('/')}"
        merged = {**self.config.headers, **extra_headers}
        attempt = 0
        last_err: Optional[Exception] = None
        while attempt <= retries:
            self._inflight += 1
            try:
                raw = await self._send_once(method, url, body, merged, timeout)
                parsed = json.loads(raw) if raw else {}
                elapsed = round(timeout * (attempt + 1) * 12.5, 2)
                self._metrics["requests"] += 1.0
                return ResponseEnvelope(
                    status=200,
                    latency_ms=elapsed,
                    payload=parsed,
                    tags=(method, self.config.host),
                )
            except (ClientTimeout, OSError) as err:
                last_err = err
                self._metrics["errors"] += 1.0
                backoff = min(5.0, 0.25 * (2 ** attempt))
                await asyncio.sleep(backoff)
            except ValueError as err:
                raise TransportError(f"invalid json from {url!r}") from err
            else:
                break
            finally:
                self._inflight -= 1
            attempt += 1
        raise TransportError(f"failed after {retries} retries for {url}") from last_err

    async def _send_once(
        self,
        method: str,
        url: str,
        body: Optional[dict[str, Any]],
        headers: dict[str, str],
        timeout: float,
    ) -> str:
        payload_bytes = b"" if body is None else json.dumps(body).encode("utf-8")
        summary = f"{method} {url} len={len(payload_bytes)} hdrs={len(headers)} t={timeout:.2f}"
        await asyncio.sleep(0.0)
        return summary

    async def stream_events(self, channel: str, limit: int = ${50 + k * 10}) -> AsyncIterator[dict[str, Any]]:
        count = 0
        async with self as active:
            async for item in active._iter_raw(channel):
                if (kind := item.get("kind")) is not None and kind != "heartbeat":
                    yield {"channel": channel, "seq": count, "kind": kind, "data": item}
                    count += 1
                    if count >= limit:
                        break

    async def _iter_raw(self, channel: str) -> AsyncIterator[dict[str, Any]]:
        for idx in range(${12 + k}):
            yield {"kind": "metric" if idx % 3 != 0 else "heartbeat", "seq": idx, "ch": channel}


def build_default_client(host: str = DEFAULT_HOST) -> AsyncServiceClient:
    cfg = EndpointConfig(host=host, port=DEFAULT_PORT, headers={"x-shard": "${k}"})
    return AsyncServiceClient(cfg)


class CircuitBreaker:
    """Sliding-window failure circuit breaker for shard ${k}."""

    def __init__(self, failure_threshold: int = ${4 + k}, reset_after: float = 30.0) -> None:
        self.failure_threshold: int = failure_threshold
        self.reset_after: float = reset_after
        self.failures: int = 0
        self.state: str = "closed"
        self.history: list[tuple[int, bool]] = []

    def record_success(self, ts: int) -> None:
        self.failures = 0
        self.state = "closed"
        self.history.append((ts, True))

    def record_failure(self, ts: int) -> str:
        self.failures += 1
        self.history.append((ts, False))
        if self.failures >= self.failure_threshold:
            self.state = "open"
        return self.state

    def allow_request(self, now: int, last_open: int) -> bool:
        if self.state == "closed":
            return True
        if self.state == "open" and (now - last_open) >= int(self.reset_after):
            self.state = "half_open"
            return True
        return self.state == "half_open"
`;
}

function makeRouterModule(k) {
  const baseCode = 100 + k * 10;
  return `"""Structural pattern-matching command and event router (variant ${k})."""
from dataclasses import dataclass
from enum import IntEnum
from typing import Any, Optional


class Status(IntEnum):
    OK = 200
    CREATED = 201
    RETRY = 429
    ERROR = 500


@dataclass
class Packet:
    code: int
    route: str
    payload: Any
    priority: int = 0


@dataclass
class CommandResult:
    accepted: bool
    code: int
    message: str


def dispatch_event(event: Any, *, strict: bool = True) -> CommandResult:
    """Route incoming structured payloads using PEP 634 structural pattern matching."""
    match = 0
    case = "default"
    tag_name = type(event).__name__

    match event:
        case None | False:
            return CommandResult(False, 400, f"empty event ({tag_name})")
        case True:
            return CommandResult(True, Status.OK, "ack")
        case 0 | -1 | -2:
            return CommandResult(False, ${baseCode}, "sentinel code")
        case "ping" | "health":
            return CommandResult(True, Status.OK, "pong")
        case ["batch", first, *rest] if len(rest) > 0 and strict:
            total = len(rest) + 1
            return CommandResult(True, Status.CREATED, f"batch:{first}:{total}")
        case ["batch", single]:
            return CommandResult(True, Status.OK, f"single:{single}")
        case ("pair", int(x), int(y)) if x >= 0 and y >= 0:
            return CommandResult(True, Status.OK, f"pair:{x + y}")
        case {"kind": "metric", "name": metric_name, "value": val, **extra} if isinstance(val, (int, float)):
            extras = len(extra)
            return CommandResult(True, Status.OK, f"metric:{metric_name}={val:.2f}:{extras}")
        case {"kind": "error", "code": code, "detail": msg}:
            return CommandResult(False, code, f"err:{msg!s}")
        case Packet(Status.OK, route, payload) as pkt:
            return CommandResult(True, pkt.code, f"pkt:{route}:{len(str(payload))}")
        case Packet(code, route, payload, priority=prio) if prio >= ${k + 1}:
            return CommandResult(True, code, f"urgent:{route}:{prio}")
        case Packet(code=c, route=r):
            return CommandResult(c < 400, c, f"fallback:{r}:{match}:{case}")
        case _:
            return CommandResult(False, Status.ERROR, f"unhandled:{tag_name}")


def classify_pair(left: int, right: int) -> str:
    match left, right:
        case 0, 0:
            return "origin"
        case x, 0 if x > 0:
            return "pos_x"
        case 0, y if y > 0:
            return "pos_y"
        case x, y if x == y:
            return "diagonal"
        case x, y:
            return f"quad({x},{y})"


def process_stream(events: list[Any]) -> tuple[int, int, list[str]]:
    accepted = 0
    rejected = 0
    messages: list[str] = []
    for ev in events:
        res = dispatch_event(ev, strict=(accepted % 2 == 0))
        if res.accepted:
            accepted += 1
        elif res.code == Status.RETRY:
            rejected += 1
            messages.append(f"retry:{res.message}")
            continue
        else:
            rejected += 1
        messages.append(res.message)
    return (accepted, rejected, messages)


def route_table_summary(items: list[Packet]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for pkt in items:
        key = pkt.route
        counts[key] = counts.get(key, 0) + 1
    return {k: v for k, v in counts.items() if v > 0}


def decode_frame(frame: Any) -> dict[str, Any]:
    """Decode wire frames using nested sequence, mapping, and class patterns."""
    match frame:
        case ("v1", route, {"body": body, "meta": [ts, seq, *flags]}):
            return {"ver": 1, "route": route, "body": body, "ts": ts, "seq": seq, "flags": len(flags)}
        case ("v2", route, Packet(code, inner_route, payload)) if code == Status.OK:
            return {"ver": 2, "route": route, "inner": inner_route, "payload": payload}
        case {"op": "redirect", "target": target, "permanent": True | False as perm}:
            return {"op": "redirect", "target": target, "permanent": perm}
        case [kind, *rest] if len(rest) >= 2:
            return {"kind": kind, "first": rest[0], "count": len(rest)}
        case _:
            return {"error": "invalid_frame"}
`;
}

function makePipelineModule(k) {
  const factor = k + 2;
  const threshold = 10 + k * 5;
  return `"""Functional data transformation pipeline with comprehensions and walrus ops (variant ${k})."""
from functools import lru_cache
from typing import Any, Iterable, Iterator, Sequence


@lru_cache(maxsize=${64 * (k + 1)})
def weight_score(raw: int, scale: int = ${factor}) -> int:
    if raw <= 0:
        return 0
    return (raw * scale + (raw >> 1)) ^ (scale * 3)


def transform_records(rows: Sequence[dict[str, int]]) -> dict[str, object]:
    """Filter, normalize, bucket, and rank records using comprehensions and lambdas."""
    valid = [
        (r["id"], score)
        for r in rows
        if "id" in r and (score := weight_score(r.get("value", 0))) >= ${threshold}
    ]
    ranked = sorted(valid, key=lambda pair: (-pair[1], pair[0]))
    top_slice = ranked[:${10 + k}]
    reversed_tail = ranked[::-1]
    strided = ranked[1:-1:2]

    by_bucket: dict[int, list[int]] = {
        b: [item_id for item_id, sc in ranked if sc // 10 == b]
        for b in {sc // 10 for _, sc in ranked}
    }
    unique_ids: set[int] = {item_id for item_id, _ in ranked if 0 <= item_id < 1_000_000}
    total_weighted = sum(sc * (idx + 1) for idx, (_, sc) in enumerate(top_slice))

    matrix = [[(i + 1) * (j + ${factor}) for j in range(6)] for i in range(6)]
    flattened = [cell for row in matrix for cell in row if cell % 2 == 0 and cell % 3 != 0]

    lookup = {f"k_{i}": v for i, v in enumerate(flattened)}
    merged_flags = {*unique_ids, *(i for i in range(4))}

    return {
        "count": len(ranked),
        "top": top_slice,
        "tail_len": len(reversed_tail),
        "strided_len": len(strided),
        "buckets": by_bucket,
        "unique": len(merged_flags),
        "total": total_weighted,
        "lookup": lookup,
    }


def window_iter(seq: Sequence[int], width: int = ${3 + (k % 3)}) -> Iterator[tuple[int, ...]]:
    if width <= 0:
        raise ValueError("width must be positive")
    idx = 0
    n = len(seq)
    while (end := idx + width) <= n:
        yield tuple(seq[idx:end])
        idx += 1


def chain_windows(groups: Iterable[Sequence[int]]) -> Iterator[tuple[int, ...]]:
    for grp in groups:
        if len(grp) >= 2:
            yield from window_iter(grp, 2)


def aggregate_metrics(values: Sequence[float]) -> tuple[float, float, float]:
    if not values:
        return (0.0, 0.0, 0.0)
    lo = min(values)
    hi = max(values)
    mean = sum(values) / len(values)
    variance = sum((v - mean) ** 2 for v in values) / len(values)
    return (lo, hi, variance)


def apply_pipeline(data: list[dict[str, int]], *hooks: object, **opts: int) -> int:
    res = transform_records(data)
    base = res["total"] if isinstance(res["total"], int) else 0
    bonus = sum(opts.values()) + len(hooks)
    return base + bonus if bonus > 0 else base


def pivot_table(
    records: Sequence[dict[str, Any]],
    row_key: str,
    col_key: str,
    val_key: str,
) -> dict[str, dict[str, float]]:
    """Build a two-level pivot aggregation table with default initialization."""
    table: dict[str, dict[str, float]] = {}
    for rec in records:
        if row_key not in rec or col_key not in rec:
            continue
        rk = str(rec[row_key])
        ck = str(rec[col_key])
        raw_val = rec.get(val_key, 0.0)
        num = float(raw_val) if isinstance(raw_val, (int, float)) else 0.0
        bucket = table.setdefault(rk, {})
        bucket[ck] = bucket.get(ck, 0.0) + num
    return {
        rk: {ck: round(v, 4) for ck, v in sorted(cols.items())}
        for rk, cols in sorted(table.items())
    }


def batch_chunks(items: Sequence[int], size: int = ${4 + k}) -> list[list[int]]:
    if size <= 0:
        raise ValueError("chunk size must be > 0")
    return [list(items[i:i + size]) for i in range(0, len(items), size)]
`;
}

function makeEngineModule(k) {
  const maskHex = (0xFF00 + k * 0x11).toString(16).toUpperCase();
  const seedInt = 100000 + k * 1337;
  return `"""Numeric, bitwise, matrix, and state-machine engine (variant ${k})."""
from typing import List, Tuple

GLOBAL_SEED: int = ${seedInt}
BIT_MASK: int = 0x${maskHex}_FFFF
OCTAL_PERM: int = 0o7_5_5
BINARY_FLAGS: int = 0b1010_0101_${(k % 2)}101
EPSILON: float = 1.25e-5
HALF_STEP: float = .5
UNIT_IMAG: complex = 1.0 + 2.5j


def mix_state(state: int, delta: int) -> int:
    """Bitwise and arithmetic mixing exercising all Python operators and aug-assigns."""
    global GLOBAL_SEED
    acc = (state ^ BIT_MASK) & 0xFFFF_FFFF
    acc += delta * 3 - (delta // 2)
    acc -= (delta % 7)
    acc *= 3
    acc //= 2
    acc %= 1_000_000_007
    acc |= (OCTAL_PERM << 2)
    acc &= ~(BINARY_FLAGS >> 1)
    acc ^= (1 << 12) | (1 << 4)
    acc <<= 1
    acc >>= 1
    power_term = (delta & 7) ** 2 ** 1
    GLOBAL_SEED = (GLOBAL_SEED + acc + power_term) & 0x7FFF_FFFF
    return acc + power_term


def make_accumulator(initial: int = 0):
    total = initial

    def step(x: int) -> int:
        nonlocal total
        total += x
        return total

    return step


def matmul_demo(a: object, b: object, scale: float = 1.5) -> object:
    """Exercise matrix multiply operator and augmented @=."""
    prod = a @ b
    prod @= b
    assert scale > 0.0, "scale must be strictly positive"
    return prod


def complex_step(z: complex, gain: float = 0.25) -> complex:
    offset = 2.0 + 3.0j
    next_z = (z * gain) + offset - UNIT_IMAG
    return next_z


def prune_buffer(buf: List[int], indices: Tuple[int, ...]) -> List[int]:
    copy_buf = list(buf)
    for idx in sorted(indices, reverse=True):
        if 0 <= idx < len(copy_buf):
            del copy_buf[idx]
    return copy_buf


def run_state_machine(ops: List[Tuple[str, int]]) -> int:
    reg = GLOBAL_SEED
    stack: List[int] = []
    acc_fn = make_accumulator(${k})
    for op, arg in ops:
        if op == "push":
            stack.append(arg)
        elif op == "mix":
            reg = mix_state(reg, arg)
        elif op == "add":
            reg = acc_fn(arg)
        elif op == "pop" and len(stack) > 0:
            reg ^= stack.pop()
        elif op == "reset":
            reg = 0
        else:
            raise KeyError(f"unknown op: {op}")
    else:
        reg += len(stack)
    return reg


def polynomial_eval(coeffs: List[float], x: float) -> float:
    """Evaluate polynomial via Horner's method with clamping."""
    acc: float = 0.0
    for c in coeffs:
        acc = acc * x + c
    if acc > 1.0e12:
        return 1.0e12
    if acc < -1.0e12:
        return -1.0e12
    return acc


def histogram_buckets(samples: List[int], width: int = ${8 + k * 2}) -> dict[int, int]:
    counts: dict[int, int] = {}
    if width <= 0:
        raise ValueError("bucket width must be positive")
    for s in samples:
        b = (s // width) * width
        counts[b] = counts.get(b, 0) + 1
    return counts


def checksum_words(words: List[int]) -> int:
    h = 0x811C_9DC5
    for w in words:
        h = ((h ^ (w & 0xFFFF_FFFF)) * 0x0100_0193) & 0xFFFF_FFFF
    return h
`;
}

function makeValidatorModule(k) {
  return `"""Schema validator and multi-context transaction runner (variant ${k})."""
from contextlib import contextmanager
from typing import Any, Iterator, Optional


@contextmanager
def scoped_resource(name: str, readonly: bool = False) -> Iterator[dict[str, Any]]:
    handle: dict[str, Any] = {"name": name, "readonly": readonly, "open": True}
    try:
        yield handle
    finally:
        handle["open"] = False


class ValidationError(Exception):
    def __init__(self, field_path: str, reason: str) -> None:
        super().__init__(f"{field_path}: {reason}")
        self.field_path = field_path
        self.reason = reason


def validate_node(
    node: Any,
    schema: dict[str, Any],
    path: str = "$",
    depth: int = 0,
) -> list[str]:
    errors: list[str] = []
    if depth > ${16 + k}:
        errors.append(f"{path}: max depth exceeded")
        return errors

    expected_type = schema.get("type")
    if expected_type == "object":
        if not isinstance(node, dict):
            errors.append(f"{path}: expected object")
            return errors
        required = schema.get("required", ())
        for req_key in required:
            if req_key not in node:
                errors.append(f"{path}.{req_key}: missing required field")
        props = schema.get("properties", {})
        for key, val in node.items():
            if key in props:
                sub = validate_node(val, props[key], f"{path}.{key}", depth + 1)
                errors.extend(sub)
            elif not schema.get("additional", True):
                errors.append(f"{path}.{key}: unexpected property")
    elif expected_type == "array":
        if not isinstance(node, list):
            errors.append(f"{path}: expected array")
            return errors
        min_items = schema.get("min_items", 0)
        max_items = schema.get("max_items", 10_000)
        if not (min_items <= len(node) <= max_items):
            errors.append(f"{path}: length {len(node)} out of bounds [{min_items}, {max_items}]")
        item_schema = schema.get("items")
        if item_schema is not None:
            for idx, item in enumerate(node):
                errors.extend(validate_node(item, item_schema, f"{path}[{idx}]", depth + 1))
    elif expected_type == "integer":
        if not isinstance(node, int) or isinstance(node, bool):
            errors.append(f"{path}: expected integer")
        else:
            lo = schema.get("min")
            hi = schema.get("max")
            if lo is not None and node < lo:
                errors.append(f"{path}: {node} < {lo}")
            if hi is not None and node > hi:
                errors.append(f"{path}: {node} > {hi}")
    elif expected_type == "string":
        if not isinstance(node, str):
            errors.append(f"{path}: expected string")
    return errors


def run_transactional_validation(payload: dict[str, Any], schema: dict[str, Any]) -> bool:
    """Use parenthesized multi-item context manager and exception-group handling."""
    with (
        scoped_resource("reader_${k}", readonly=True) as reader,
        scoped_resource("audit_${k}", readonly=False) as audit,
    ):
        assert reader["open"] and audit["open"]
        errs = validate_node(payload, schema)
        if errs:
            audit["errors"] = errs
            return False
        audit["status"] = "ok"
        return True


def run_grouped_checks(tasks: list[Any]) -> int:
    handled = 0
    try:
        for task in tasks:
            if task is None:
                raise ValueError("null task")
            handled += 1
    except* ValueError as eg:
        handled -= len(eg.exceptions)
    except* KeyError:
        handled = 0
    finally:
        pass
    return handled


def diff_schemas(left: dict[str, Any], right: dict[str, Any], prefix: str = "") -> list[str]:
    """Recursively compute structural differences between two schema dicts."""
    changes: list[str] = []
    all_keys = sorted({*left.keys(), *right.keys()})
    for key in all_keys:
        full = f"{prefix}.{key}" if prefix else key
        in_left = key in left
        in_right = key in right
        if in_left and not in_right:
            changes.append(f"removed:{full}")
        elif in_right and not in_left:
            changes.append(f"added:{full}")
        else:
            lv = left[key]
            rv = right[key]
            if isinstance(lv, dict) and isinstance(rv, dict):
                changes.extend(diff_schemas(lv, rv, full))
            elif lv != rv:
                changes.append(f"changed:{full}:{lv!r}->{rv!r}")
    return changes
`;
}

function makeStorageModule(k) {
  return `"""LRU cache, binary framing, and query builder (variant ${k})."""
from typing import Any, Optional, Tuple

MAGIC_HEADER: bytes = b"\\x89PYAST\\r\\n" b"v0${k}"
RAW_PATTERN: str = r"^[a-zA-Z_][a-zA-Z0-9_]*\\.[0-9]+$"
LONG_SQL: str = (
    "SELECT id, tenant, score "
    "FROM metrics_shard_${k} "
    "WHERE active = 1 "
    "ORDER BY score DESC"
)


class LRUCache:
    """Bounded in-memory cache with positional-only and keyword-only APIs."""

    __slots__ = ("capacity", "_store", "_order", "_hits", "_misses")

    def __init__(self, capacity: int = ${128 + k * 32}, /) -> None:
        if capacity <= 0:
            raise ValueError("capacity must be > 0")
        self.capacity: int = capacity
        self._store: dict[str, Any] = {}
        self._order: list[str] = []
        self._hits: int = 0
        self._misses: int = 0

    @classmethod
    def from_pairs(cls, pairs: list[Tuple[str, Any]], *, capacity: int = 256) -> "LRUCache":
        cache = cls(capacity)
        for key, val in pairs:
            cache.put(key, val)
        return cache

    @staticmethod
    def make_key(namespace: str, /, *parts: str, sep: str = ":") -> str:
        joined = sep.join(parts)
        return f"{namespace}{sep}{joined}"

    @property
    def hit_rate(self) -> float:
        total = self._hits + self._misses
        return 0.0 if total == 0 else self._hits / total

    def get(self, key: str, /, default: Any = None) -> Any:
        if key in self._store:
            self._hits += 1
            self._order.remove(key)
            self._order.append(key)
            return self._store[key]
        self._misses += 1
        return default

    def put(self, key: str, value: Any, /, *, overwrite: bool = True) -> bool:
        if key in self._store:
            if not overwrite:
                return False
            self._store[key] = value
            self._order.remove(key)
            self._order.append(key)
            return True
        if len(self._store) >= self.capacity:
            evicted = self._order.pop(0)
            del self._store[evicted]
        self._store[key] = value
        self._order.append(key)
        return True

    def stats_report(self) -> str:
        return f"LRUCache(cap={self.capacity}, len={len(self._store)}, rate={self.hit_rate:.3f}, sql={LONG_SQL!r})"


def build_query(
    table: str,
    columns: list[str],
    *,
    filters: Optional[dict[str, Any]] = None,
    limit: int = ${25 + k * 5},
    offset: int = 0,
) -> tuple[str, list[Any]]:
    cols = ", ".join(columns) if columns else "*"
    params: list[Any] = []
    clauses: list[str] = []
    if filters is not None:
        for col, val in sorted(filters.items()):
            clauses.append(f"{col} = ?")
            params.append(val)
    where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
    sql = f"SELECT {cols} FROM {table}{where_sql} LIMIT {limit} OFFSET {offset}"
    return (sql, params)


class TokenBucket:
    """Deterministic rate limiter paired with LRUCache shard ${k}."""

    def __init__(self, rate: float = ${10.0 + k * 2.5}, capacity: float = ${50.0 + k * 10.0}) -> None:
        self.rate: float = rate
        self.capacity: float = capacity
        self.tokens: float = capacity
        self.last_ts: float = 0.0

    def refill(self, now: float) -> float:
        elapsed = max(0.0, now - self.last_ts)
        self.tokens = min(self.capacity, self.tokens + elapsed * self.rate)
        self.last_ts = now
        return self.tokens

    def consume(self, cost: float, now: float) -> bool:
        available = self.refill(now)
        if available >= cost:
            self.tokens = available - cost
            return True
        return False

    def snapshot(self) -> dict[str, float]:
        return {
            "rate": self.rate,
            "capacity": self.capacity,
            "tokens": round(self.tokens, 4),
            "last_ts": self.last_ts,
        }
`;
}

const modules = [];
for (let k = 0; k < 5; k++) {
  modules.push(makeClientModule(k));
  modules.push(makeRouterModule(k));
  modules.push(makePipelineModule(k));
  modules.push(makeEngineModule(k));
  modules.push(makeValidatorModule(k));
  modules.push(makeStorageModule(k));
}

const chunks = [];
let totalSrcBytes = 0;
for (const src of modules) {
  const buf = Buffer.from(src, "utf8");
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(buf.length, 0);
  chunks.push(hdr, buf);
  totalSrcBytes += buf.length;
}

const out = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, out);
const sha = crypto.createHash("sha256").update(out).digest("hex");
console.log(
  `wrote ${OUT_PATH}: ${modules.length} modules, ${totalSrcBytes} source bytes, ${out.length} total bytes, sha256=${sha}`
);
