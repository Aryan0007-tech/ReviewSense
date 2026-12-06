"""English aspect mentions with clause-local polarity and offsets into the source review."""
import re
from array import array
from collections import defaultdict
from functools import lru_cache

from model_service import POSITIVE_WORDS, NEGATIVE_WORDS

ASPECTS = {
    "Battery": r"batter(?:y|ies)|battery life|battery backup",
    "Camera": r"cameras?|photos?|pictures?|autofocus|lenses|lens",
    "Display": r"screens?|displays?|resolution",
    "Charging": r"charg(?:ing|ers?)",
    "Sound": r"sound|audio|bass|speakers?|microphones?",
    "Performance": r"performance|processors?|speed|responsiveness",
    "Fit": r"fits?|fitting|siz(?:e|es|ing)|cushioning|comfort",
    "Fabric": r"fabrics?|stitching|threads?|cotton|material",
    "Delivery": r"deliver(?:y|ies|ed)|shipping|courier",
    "Packaging": r"packag(?:e|es|ing)|packing",
    "Price": r"pric(?:e|es|ing)|value for money|cost",
    "Durability": r"durability|build quality|construction",
    "Support": r"customer service|support|refunds?|warranty",
}
ASPECT = re.compile(r"\b(?:" + "|".join(f"(?P<a{i}>{pattern})" for i, pattern in enumerate(ASPECTS.values())) + r")\b", re.I)
NAMES = list(ASPECTS)
SPLIT = re.compile(r"[,;.!?\n]+|\b(?:but|whereas|although|while|however|yet|though)\b", re.I)
AND = re.compile(r"\s+(?:and|with)\s+", re.I)
POS = POSITIVE_WORDS | {"sharp", "clear", "bright", "fast", "responsive", "affordable", "reliable", "beautiful", "impressive", "quick", "accurate", "strong"}
NEG = NEGATIVE_WORDS | {"blurry", "blurred", "grainy", "dim", "sluggish", "overpriced", "expensive", "weak", "uncomfortable", "loose", "mediocre", "unreliable", "awful", "noisy", "laggy"}
SPECIAL = {
    "negative": r"drain(?:s|ed|ing)?\s*(?:very\s+)?(?:fast|quickly|rapidly)?|runs? out|dies?\s+(?:fast|quickly)|died|short[- ]lived|too (?:small|large|tight|loose)|out of focus|stopped working|doesn['’]t (?:work|last|charge)|won['’]t (?:work|charge)|poorly lit",
    "positive": r"lasts? (?:all day|for days|(?:nearly )?(?:two|three) (?:full )?days)|long[- ]lasting|works well|worth (?:the price|every penny)|value for money|fits? (?:well|perfectly)|in focus",
}
OPINION = re.compile(
    r"\b(?:(?P<pos>" + SPECIAL["positive"] + "|" + "|".join(sorted(POS)) +
    r")|(?P<neg>" + SPECIAL["negative"] + "|" + "|".join(sorted(NEG)) + r"))\b", re.I)
NEGATION = re.compile(r"\b(?:not|never|no|hardly|\w+n['’]t)(?:\s+(?:very|that|really|quite|particularly|so|at all)){0,2}\s*$", re.I)
LABELS = ("positive", "negative", "neutral")


def polarity(text):
    score = 0
    for cue in OPINION.finditer(text):
        sign = 1 if cue.lastgroup == "pos" else -1
        if NEGATION.search(text[max(0, cue.start()-40):cue.start()]):
            sign *= -1
        score += sign
    return "positive" if score > 0 else "negative" if score < 0 else "neutral"


def aspect_spans(text):
    """Separate independently evaluated aspects, retaining shared predicates."""
    start = 0
    for stop in SPLIT.finditer(text):
        yield from coordinated_spans(text, start, stop.start())
        start = stop.end()
    yield from coordinated_spans(text, start, len(text))


def coordinated_spans(text, start, end):
    for join in AND.finditer(text, start, end):
        left = text[start:join.start()]
        right = text[join.end():end]
        if ASPECT.search(left) and ASPECT.search(right) and OPINION.search(left):
            yield start, join.start()
            start = join.end()
    yield start, end


def mentions(text):
    if not ASPECT.search(text):
        return ()
    found = []
    for start, end in aspect_spans(text):
        clause = text[start:end]
        aspects = {NAMES[int(match.lastgroup[1:])] for match in ASPECT.finditer(clause)}
        if aspects:
            label = polarity(clause)
            found.extend((aspect, label, start, end) for aspect in aspects)
    return tuple(found)


def index_aspects(reviews):
    # Packed triples refer to rows and character spans; review text stays in the dataframe.
    buckets = defaultdict(lambda: {label: array("I") for label in LABELS})
    cached = lru_cache(maxsize=2048)(mentions)
    for row, review in enumerate(reviews):
        for aspect, label, start, end in cached(str(review)):
            buckets[aspect][label].extend((row, start, end))
    summary = []
    for name, by_label in buckets.items():
        counts = {label: len(values) // 3 for label, values in by_label.items()}
        summary.append({"name": name, "total": sum(counts.values()), "counts": counts})
    return sorted(summary, key=lambda item: (-item["total"], item["name"])), dict(buckets)
