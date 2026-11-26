from __future__ import annotations

# Focused curated prompts for YOLOE-11s-seg (high precision, zero background noise like "dust"/"window frame")
EYEWEAR_PROMPTS: tuple[str, ...] = (
    "eyeglasses",
    "glasses",
    "sunglasses",
)

COMMON_OBJECT_MAP: dict[str, str] = {
    "adhesive tape": "cinta",
    "duct tape": "cinta",
    "tape": "cinta",
    "soda bottle": "gaseosa",
    "plastic bottle": "botella",
    "water bottle": "botella",
    "bottle": "botella",
    "soda can": "lata",
    "beverage can": "lata",
    "cup": "vaso",
    "drinking glass": "vaso",
    "mug": "taza",
    "smartphone": "celular",
    "cell phone": "celular",
    "scissors": "tijeras",
    "pen": "lapicero",
    "pencil": "lápiz",
    "headphones": "audífonos",
    "earbuds": "audífonos",
    "computer mouse": "mouse",
    "book": "libro",
    "notebook": "cuaderno",
    "keys": "llaves",
    "wallet": "billetera",
    "remote control": "control remoto",
    "game controller": "mando",
    "watch": "reloj",
    "baseball cap": "gorra",
    "charger cable": "cable",
    "spoon": "cuchara",
    "apple": "manzana",
    "banana": "plátano",
}

ALL_CURATED_PROMPTS: list[str] = list(EYEWEAR_PROMPTS) + list(COMMON_OBJECT_MAP.keys())
_EYEWEAR_SET: frozenset[str] = frozenset(EYEWEAR_PROMPTS)


def is_eyewear_prompt(prompt: str) -> bool:
    return prompt in _EYEWEAR_SET


def map_common_object(prompt: str) -> str | None:
    return COMMON_OBJECT_MAP.get(prompt)
