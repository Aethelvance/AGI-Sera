from __future__ import annotations

# Curated English prompts for YOLOE-26l-seg (MobileCLIP-BLT performs sharpest in English).
# Kept focused (~65 everyday objects + eyewear + explicit hand/face distractors) so
# RepRTA text-region alignment maintains crisp separation without open-set dilution.
EYEWEAR_PROMPTS: tuple[str, ...] = (
    "eyeglasses",
    "glasses",
    "sunglasses",
)

# Explicit distractor prompts let YOLOE-26 assign empty hands/fists/faces to themselves
# instead of falsely matching a fist or background skin against cups/bottles.
DISTRACTOR_PROMPTS: tuple[str, ...] = (
    "human hand",
    "closed fist",
    "fingers",
    "human face",
    "person",
)

COMMON_OBJECT_MAP: dict[str, str] = {
    # Drinks & containers
    "water bottle": "botella",
    "plastic bottle": "botella",
    "glass bottle": "botella",
    "soda bottle": "gaseosa",
    "thermos": "termo",
    "soda can": "lata",
    "beverage can": "lata",
    "cup": "vaso",
    "drinking glass": "vaso",
    "tumbler": "vaso",
    "coffee mug": "taza",
    # Headwear & wearables
    "baseball cap": "gorra",
    "beanie": "gorro",
    "hat": "sombrero",
    "helmet": "casco",
    "motorcycle helmet": "casco",
    "bicycle helmet": "casco",
    "headphones": "audífonos",
    "earbuds": "audífonos",
    "wristwatch": "reloj",
    # Tech & desk gear
    "smartphone": "celular",
    "cell phone": "celular",
    "tablet": "tablet",
    "laptop": "laptop",
    "computer mouse": "mouse",
    "keyboard": "teclado",
    "game controller": "mando",
    "remote control": "control remoto",
    "microphone": "micrófono",
    "camera": "cámara",
    "power bank": "batería portátil",
    "usb flash drive": "USB",
    "charger cable": "cable",
    "calculator": "calculadora",
    # Stationery & study
    "pen": "lapicero",
    "pencil": "lápiz",
    "marker": "plumón",
    "scissors": "tijeras",
    "adhesive tape": "cinta",
    "duct tape": "cinta",
    "tape roll": "cinta",
    "book": "libro",
    "notebook": "cuaderno",
    "stapler": "engrapador",
    "ruler": "regla",
    # Personal & everyday items
    "keys": "llaves",
    "keychain": "llavero",
    "wallet": "billetera",
    "backpack": "mochila",
    "plush toy": "peluche",
    "rubik's cube": "cubo rubik",
    "perfume bottle": "perfume",
    "spray bottle": "atomizador",
    "umbrella": "paraguas",
    "flashlight": "linterna",
    "screwdriver": "desarmador",
    "pliers": "alicate",
    # Food & cutlery
    "spoon": "cuchara",
    "fork": "tenedor",
    "plate": "plato",
    "bowl": "tazón",
    "apple": "manzana",
    "banana": "plátano",
    "orange fruit": "naranja",
    "snack bag": "snack",
}

ALL_CURATED_PROMPTS: list[str] = (
    list(EYEWEAR_PROMPTS) + list(DISTRACTOR_PROMPTS) + list(COMMON_OBJECT_MAP.keys())
)
_EYEWEAR_SET: frozenset[str] = frozenset(EYEWEAR_PROMPTS)
_DISTRACTOR_SET: frozenset[str] = frozenset(DISTRACTOR_PROMPTS)


def is_eyewear_prompt(prompt: str) -> bool:
    return prompt in _EYEWEAR_SET


def is_distractor_prompt(prompt: str) -> bool:
    return prompt in _DISTRACTOR_SET


def map_common_object(prompt: str) -> str | None:
    return COMMON_OBJECT_MAP.get(prompt)
