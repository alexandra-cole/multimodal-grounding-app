"""Pydantic models shared by the engine, the API and the tests."""

from __future__ import annotations

import json
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

COORD_MIN = 0
COORD_MAX = 1000

Severity = Literal["LOW", "MED", "HIGH"]
EventType = Literal["meta", "text", "box", "telemetry", "error", "done"]


def _clamp(value: float) -> int:
    """Round and clamp a coordinate into the [0, 1000] normalized range."""
    return int(max(COORD_MIN, min(COORD_MAX, round(float(value)))))


class GroundedBox(BaseModel):
    """One region of interest returned by the VLM.

    Coordinates follow the [ymin, xmin, ymax, xmax] convention on a 0-1000
    normalized scale, independent of the image's pixel size.
    """

    id: int = 0
    label: str = Field(min_length=1, max_length=120)
    ymin: int = Field(ge=COORD_MIN, le=COORD_MAX)
    xmin: int = Field(ge=COORD_MIN, le=COORD_MAX)
    ymax: int = Field(ge=COORD_MIN, le=COORD_MAX)
    xmax: int = Field(ge=COORD_MIN, le=COORD_MAX)
    severity: Severity = "MED"

    @field_validator("ymin", "xmin", "ymax", "xmax", mode="before")
    @classmethod
    def clamp_coordinate(cls, v: object) -> int:
        # Models sometimes return 1003 or -2; clamp instead of rejecting.
        return _clamp(float(v))  # type: ignore[arg-type]

    @field_validator("severity", mode="before")
    @classmethod
    def normalize_severity(cls, v: object) -> str:
        s = str(v or "MED").strip().upper()
        if s in {"MEDIUM", "MODERATE"}:
            return "MED"
        if s in {"CRITICAL", "SEVERE"}:
            return "HIGH"
        if s in {"MINOR"}:
            return "LOW"
        return s if s in {"LOW", "MED", "HIGH"} else "MED"

    @field_validator("label", mode="before")
    @classmethod
    def clean_label(cls, v: object) -> str:
        return (str(v or "").strip() or "region")[:120]

    @model_validator(mode="after")
    def order_corners(self) -> "GroundedBox":
        # Guarantee min <= max even if the model swapped corners.
        if self.ymin > self.ymax:
            self.ymin, self.ymax = self.ymax, self.ymin
        if self.xmin > self.xmax:
            self.xmin, self.xmax = self.xmax, self.xmin
        return self

    @property
    def box_2d(self) -> list[int]:
        return [self.ymin, self.xmin, self.ymax, self.xmax]


class StreamEvent(BaseModel):
    """A single Server-Sent Event emitted by the analysis stream."""

    event: EventType
    data: dict

    def to_sse(self) -> dict:
        """Shape accepted by sse_starlette's EventSourceResponse."""
        return {"event": self.event, "data": json.dumps(self.data, separators=(",", ":"))}


class Telemetry(BaseModel):
    transcription_ms: float | None = None
    ttft_ms: float | None = None
    total_ms: float = 0.0
    image_width: int = 0
    image_height: int = 0
    model: str = ""
    mock: bool = False
