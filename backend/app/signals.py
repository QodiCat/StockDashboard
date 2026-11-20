from datetime import datetime, timezone

from sqlalchemy import select

from .db import Session, SignalEvent, SignalRule

DEFAULT_RULES = [
    {'name': '情绪冰点', 'metric': 'emotion', 'operator': 'lt', 'threshold': 20},
    {'name': '情绪过热', 'metric': 'emotion', 'operator': 'gt', 'threshold': 80},
    {'name': '高封板率', 'metric': 'seal_rate', 'operator': 'gt', 'threshold': .75},
    {'name': '低封板率', 'metric': 'seal_rate', 'operator': 'lt', 'threshold': .5},
    {'name': '高位连板', 'metric': 'ladder_height', 'operator': 'gte', 'threshold': 6},
]


def matches(value, op, threshold):
    if value is None:
        return False
    return {'gt': value > threshold, 'lt': value < threshold, 'gte': value >= threshold,
            'lte': value <= threshold, 'eq': value == threshold}[op]


def seed():
    with Session.begin() as db:
        if db.scalar(select(SignalRule).limit(1)) is None:
            for rule in DEFAULT_RULES:
                db.add(SignalRule(payload={**rule, 'enabled': True, 'cooldown_seconds': 3600, 'level': 'info'}))


def evaluate(dataset_id, snapshot, day):
    values = {**snapshot['metrics'], 'emotion': snapshot['emotion']['value'], 'funds': snapshot['funds']['value']}
    with Session.begin() as db:
        for rule in db.scalars(select(SignalRule)).all():
            p = rule.payload
            if not p['enabled'] or not matches(values.get(p['metric']), p['operator'], p['threshold']):
                continue
            prior = db.scalar(select(SignalEvent).where(SignalEvent.rule_id == rule.id).order_by(SignalEvent.id.desc()).limit(1))
            now = datetime.now(timezone.utc)
            if prior and (prior.dataset_id == dataset_id or (now - prior.created_at.replace(tzinfo=timezone.utc)).total_seconds() < p['cooldown_seconds']):
                continue
            db.add(SignalEvent(rule_id=rule.id, dataset_id=dataset_id, payload={
                'name': p['name'], 'metric': p['metric'], 'value': values[p['metric']],
                'condition': f'{p["operator"]} {p["threshold"]}', 'trade_date': day,
                'triggered_at': now.isoformat(), 'level': p['level'], 'formula_version': snapshot['formula_version']}))
