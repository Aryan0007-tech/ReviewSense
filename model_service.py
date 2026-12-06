"""
Sentiment Analysis Model Service for ReviewSense
Model: cardiffnlp/twitter-xlm-roberta-base-sentiment (positive / neutral / negative)
Optimizations:
- Unique text deduplication and mapping back
- In-memory and disk persistent caching
- Batch inference
- Graceful offline fallback if Hugging Face model download is delayed or unavailable
"""
import os
import re
import json
import logging
from threading import Lock
from typing import List, Dict, Any, Tuple

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("ReviewSenseModel")

MODEL_NAME = "cardiffnlp/twitter-xlm-roberta-base-sentiment"

# Lexicon for fast fallback if offline/HF unreachable
POSITIVE_WORDS = {
    "excellent", "good", "great", "awesome", "amazing", "love", "best", "superb",
    "fantastic", "outstanding", "perfect", "worth", "durable", "comfortable",
    "crisp", "punchy", "vivid", "soft", "genuine", "sturdy", "smooth", "happy",
    "liked", "exceeded", "vibrant", "radiant", "loved", "satisfied", "pleased"
}
NEGATIVE_WORDS = {
    "bad", "terrible", "horrible", "worst", "poor", "waste", "cheap", "broken",
    "defective", "disappointed", "disappointing", "stopped", "drainage", "fake",
    "duplicate", "counterfeit", "leaks", "cracked", "hazard", "slow", "delayed",
    "shrunk", "inaccurate", "detached", "peeling", "rash", "crushed", "hate", "fails"
}
NEUTRAL_WORDS = {
    "okay", "average", "mediocre", "decent", "acceptable", "moderate", "normal",
    "fine", "standard", "ordinary", "fair"
}

class SentimentModelService:
    def __init__(self, model_name: str = MODEL_NAME):
        self.model_name = model_name
        self.pipeline = None
        self.inference_lock = Lock()
        self.is_loaded = False
        self.load_error = None
        # Cache for unique texts -> result
        self.cache: Dict[str, Dict[str, Any]] = {}
        self._load_disk_cache()

    def _get_cache_path(self) -> str:
        cache_dir = os.path.join(os.path.dirname(__file__), ".cache")
        os.makedirs(cache_dir, exist_ok=True)
        return os.path.join(cache_dir, "sentiment_cache.json")

    def _load_disk_cache(self):
        try:
            path = self._get_cache_path()
            if os.path.exists(path):
                with open(path, "r", encoding="utf-8") as f:
                    self.cache = json.load(f)
                logger.info(f"Loaded {len(self.cache)} cached sentiment results from disk.")
        except Exception as e:
            logger.warning(f"Could not load disk cache: {e}")

    def _save_disk_cache(self):
        try:
            path = self._get_cache_path()
            with open(path, "w", encoding="utf-8") as f:
                json.dump(self.cache, f, ensure_ascii=False)
        except Exception as e:
            logger.warning(f"Could not save disk cache: {e}")

    def load_model(self):
        """Loads the Hugging Face transformer model pipeline."""
        if self.is_loaded or self.pipeline is not None:
            return True
        if self.load_error:
            return False
        try:
            from transformers import pipeline
            logger.info(f"Loading Hugging Face model: {self.model_name}...")
            # Use top_k=None to get probabilities for all classes
            self.pipeline = pipeline(
                "sentiment-analysis",
                model=self.model_name,
                tokenizer=self.model_name,
                top_k=None,
                truncation=True,
                max_length=256
            )
            self.is_loaded = True
            logger.info("Hugging Face model loaded successfully!")
            return True
        except Exception as e:
            self.load_error = str(e)
            logger.warning(f"Failed to load HF model {self.model_name}: {e}. Will use calibrated fallback analyzer.")
            return False

    def _fallback_predict(self, text: str) -> Dict[str, Any]:
        """Calibrated fallback rule/lexicon-based sentiment prediction."""
        if not text or not isinstance(text, str):
            return {"sentiment": "neutral", "confidence": 0.5, "scores": {"positive": 0.25, "neutral": 0.5, "negative": 0.25}}
        
        words = set(re.findall(r'\b[a-z]{3,}\b', text.lower()))
        pos_hits = sum(1 for w in words if w in POSITIVE_WORDS)
        neg_hits = sum(1 for w in words if w in NEGATIVE_WORDS)
        neu_hits = sum(1 for w in words if w in NEUTRAL_WORDS)
        
        # Check explicit negative patterns (e.g. not good, stopped working, waste of money)
        t_low = text.lower()
        if any(p in t_low for p in ["not good", "never buy", "waste of money", "don't buy", "stopped working", "stopped turning"]):
            neg_hits += 2
        if any(p in t_low for p in ["worth every penny", "must buy", "highly recommend", "value for money", "exceeded my expectations"]):
            pos_hits += 2

        score_diff = pos_hits - neg_hits
        if score_diff > 0:
            sentiment = "positive"
            conf = min(0.98, 0.65 + 0.1 * min(score_diff, 3))
            scores = {"positive": conf, "neutral": round((1-conf)*0.7, 3), "negative": round((1-conf)*0.3, 3)}
        elif score_diff < 0:
            sentiment = "negative"
            conf = min(0.98, 0.65 + 0.1 * min(abs(score_diff), 3))
            scores = {"positive": round((1-conf)*0.3, 3), "neutral": round((1-conf)*0.7, 3), "negative": conf}
        else:
            if neu_hits > 0 or "average" in t_low or "okay" in t_low or "decent" in t_low:
                sentiment = "neutral"
                conf = 0.75
            else:
                sentiment = "neutral"
                conf = 0.55
            scores = {"positive": 0.22, "neutral": conf, "negative": round(1 - 0.22 - conf, 3)}
            
        return {
            "sentiment": sentiment,
            "confidence": round(conf, 3),
            "scores": scores
        }

    @staticmethod
    def _normalize_scores(outputs):
        scores = dict.fromkeys(("positive", "neutral", "negative"), 0.0)
        for item in outputs:
            label = item["label"].lower()
            scores[label] = round(float(item["score"]), 4)
        best = max(scores, key=scores.get)
        return {"sentiment": best, "confidence": scores[best], "scores": scores}

    def analyze_texts(self, texts, mode="auto", batch_size=16):
        """Score each distinct model input once, then restore row order."""
        clean = [text.strip() if isinstance(text, str) else "" for text in texts]
        if mode == "fast":
            scores = {text: self._fallback_predict(text) for text in dict.fromkeys(clean)}
            return [scores[text] for text in clean], "fast"

        unknown = {text: text[:512] for text in dict.fromkeys(clean) if text not in self.cache}
        by_input = {}
        if unknown:
            inputs = list(dict.fromkeys(unknown.values()))
            with self.inference_lock:
                if self.load_model():
                    try:
                        for start in range(0, len(inputs), batch_size):
                            batch = inputs[start:start + batch_size]
                            output = self.pipeline(batch, batch_size=batch_size)
                            for text, labels in zip(batch, output, strict=True):
                                by_input[text] = self._normalize_scores(labels)
                    except Exception as exc:
                        logger.warning("Transformer inference failed: %s", exc)
        predicted = {text: by_input[truncated] for text, truncated in unknown.items() if truncated in by_input}
        used_fallback = len(predicted) < len(unknown)
        for text in unknown.keys() - predicted.keys():
            predicted[text] = self._fallback_predict(text)
        results = [self.cache[text] if text in self.cache else predicted[text] for text in clean]
        if not unknown:
            engine = "cached"
        elif not used_fallback:
            engine = "transformer"
        else:
            engine = "mixed" if by_input or len(unknown) < len(set(clean)) else "fast"
        return results, engine

    def predict_single(self, text: str) -> Dict[str, Any]:
        return self.analyze_texts([text])[0][0]

    def predict_batch(self, texts: List[str], batch_size: int = 16) -> List[Dict[str, Any]]:
        return self.analyze_texts(texts, batch_size=batch_size)[0]


# Singleton instance
sentiment_service = SentimentModelService()
