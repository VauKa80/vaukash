"""
VauKash - Data Quality Service.
Handles:
1. Duplicate detection and deduplication / merging.
2. Category suggestions for uncategorized transactions based on rules, payees, and historical patterns.
3. Quality checks and audit stats (anomalies, missing counterparts, zero amounts).
"""

import re
from datetime import datetime, timedelta
from collections import Counter
import json

from .rule_engine import apply_rules_to_tx, match_payee


def normalize_text(text: str) -> str:
    """Normalizes text for fuzzy matching by removing punctuation, extra spaces, and lowercase."""
    if not text:
        return ""
    text = text.lower()
    text = re.sub(r'[^a-z0-9äöüß\s]', ' ', text)
    return re.sub(r'\s+', ' ', text).strip()


def extract_meaningful_tokens(text: str) -> set:
    """Extracts significant word tokens of at least 3 chars, skipping typical banking/legal stop words."""
    if not text:
        return set()
    raw_tokens = re.findall(r'[a-zA-ZäöüßÄÖÜ]{3,}', text.lower())
    stop_words = {
        'und', 'oder', 'der', 'die', 'das', 'dem', 'den', 'des', 'ein', 'eine', 'einer', 'einem',
        'fuer', 'für', 'mit', 'von', 'aus', 'zur', 'zum', 'bei', 'ueber', 'über',
        'gmbh', 'ag', 'co', 'kg', 'ug', 'sa', 'sarl', 's.a', 's.c.a', 'ltd', 'limited', 'inc', 'corp',
        'iban', 'bic', 'ref', 'kref', 'svwz', 'erev', 'mref', 'cred', 'debitk', 'visa', 'mastercard',
        'datum', 'uhr', 'auftraggeber', 'empfaenger', 'buchung', 'kartenzahlung', 'lastschrift',
        'gutschrift', 'dauerauftrag', 'ueberweisung', 'überweisung', 'sepa', 'online', 'giro'
    }
    return {w for w in raw_tokens if w not in stop_words and not w.isdigit()}


AGGREGATOR_PATTERNS = [
    r'paypal', r'amazon payments', r'amazon digital', r'klarna', r'stripe',
    r'sumup', r'curve', r'apple\.com', r'google play', r'kreditkartenabrechnung'
]


def is_payment_aggregator(payee: str) -> bool:
    if not payee:
        return False
    p = payee.lower()
    return any(re.search(pat, p) for pat in AGGREGATOR_PATTERNS)


def extract_reference_ids(text: str):
    """
    Extracts structured transaction reference IDs and timestamps from text.
    Returns a tuple of (strong_refs, weak_refs).
    """
    if not text:
        return set(), set()
    strong = set()
    weak = set()

    # 1. Amazon order numbers (e.g. 304-7933394-7157933, D01-5057962-3397460)
    for m in re.finditer(r'\b[A-Za-z0-9]{3}-\d{7}-\d{7}\b', text):
        strong.add(m.group(0).upper())

    # 2. PayPal / Banking 10-18 digit IDs
    for m in re.finditer(r'\b\d{10,18}\b', text):
        strong.add(m.group(0))

    # 3. PayPal transaction codes (e.g., PP.1234.PP or PayPal: 4X98127398127391A)
    for m in re.finditer(r'(?:paypal|pp)[\s.:*#\-]+([a-z0-9]{10,20})\b', text, re.IGNORECASE):
        strong.add(m.group(1).upper())

    # 4. Alphanumeric transaction reference codes (12-20 characters with letters and numbers, excluding IBANs)
    for m in re.finditer(r'\b(?=[a-zA-Z0-9]*[0-9])(?=[a-zA-Z0-9]*[a-zA-Z])[a-zA-Z0-9]{12,20}\b', text):
        val = m.group(0).upper()
        if not re.match(r'^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$', val):
            strong.add(val)

    # 5. QR / Invoice refs like X840794579QR
    for m in re.finditer(r'\b[A-Z]\d{7,12}(?:QR|[A-Z]{1,3})', text):
        strong.add(m.group(0).upper())

    # 6. Explicit reference prefixes (must contain at least one digit to avoid payee names)
    for m in re.finditer(r'(?:rechnungsnummer|rechnungs-nr|rechnung|rnr|auftrag|ticket|mandat|kref|erev|svwz|smk)[:\s#\']*([a-z0-9\-]{4,20})', text, re.IGNORECASE):
        val = m.group(1).upper()
        if any(c.isdigit() for c in val):
            strong.add(val)

    # 7. Card / transaction timestamps: e.g. 14.05 12:30 or 12:30 Uhr or 12:30:45 or YYYY-MM-DD HH:MM
    for m in re.finditer(r'(?:\b\d{1,2}\.\d{1,2}\.?\s+)?\b([012]?\d):([0-5]\d)(?::[0-5]\d)?(?:[.\s]*uhr)?\b', text, re.IGNORECASE):
        h, mn = int(m.group(1)), int(m.group(2))
        if 0 <= h <= 23 and 0 <= mn <= 59:
            weak.add(f'{h:02d}:{mn:02d}')
    for m in re.finditer(r'\d{4}-\d{2}-\d{2}[T\s](\d{2})[.:](\d{2})', text):
        weak.add(f'{m.group(1)}:{m.group(2)}')

    return strong, weak


def payees_match(p1: str, p2: str) -> bool:
    n1 = normalize_text(p1)
    n2 = normalize_text(p2)
    if not n1 and not n2:
        return True
    if not n1 or not n2:
        return False
    if n1 == n2:
        return True
    toks1 = set(n1.split())
    toks2 = set(n2.split())
    if toks1.issubset(toks2) or toks2.issubset(toks1):
        return True
    common = toks1 & toks2
    diff1 = toks1 - toks2
    diff2 = toks2 - toks1
    # Distinguish distinct names (e.g. Arun vs Kiran Oepen)
    if diff1 and diff2 and len(common) <= len(diff1):
        return False
    if (len(n1) >= 6 and n1 in n2) or (len(n2) >= 6 and n2 in n1):
        return True
    return False


def compute_text_similarity(p1: str, p2: str, purp1: str = "", purp2: str = "") -> float:
    """
    Computes a similarity score between two transactions (payee + purpose).
    Returns a score between 0.0 and 1.0.
    """
    p1_norm = normalize_text(p1)
    p2_norm = normalize_text(p2)

    # Exact payee match
    if p1_norm and p2_norm and p1_norm == p2_norm:
        return 1.0

    # Payee substring match (e.g. "Paypal Europe" in "Paypal Europe S.a.r.l.")
    if p1_norm and p2_norm:
        if (len(p1_norm) >= 4 and p1_norm in p2_norm) or (len(p2_norm) >= 4 and p2_norm in p1_norm):
            return 0.9

    tokens1 = extract_meaningful_tokens(f"{p1} {purp1}")
    tokens2 = extract_meaningful_tokens(f"{p2} {purp2}")

    if not tokens1 or not tokens2:
        # If payee was empty, compare purpose directly
        if purp1 and purp2:
            pu1 = normalize_text(purp1)
            pu2 = normalize_text(purp2)
            if pu1 == pu2:
                return 0.95
            if (len(pu1) >= 6 and pu1 in pu2) or (len(pu2) >= 6 and pu2 in pu1):
                return 0.85
        return 0.0

    intersection = tokens1 & tokens2
    union = tokens1 | tokens2
    if not union:
        return 0.0

    jaccard = len(intersection) / len(union)

    # Give high weight if key payee tokens match
    payee_tokens1 = extract_meaningful_tokens(p1)
    payee_tokens2 = extract_meaningful_tokens(p2)
    if payee_tokens1 and payee_tokens2 and (payee_tokens1 & payee_tokens2):
        return max(jaccard, 0.8)

    return jaccard


def find_duplicate_transactions(conn, account_id=None, mode='fuzzy', max_groups=200):
    """
    Searches for duplicate transactions based on matching amount, close dates, and payee/purpose similarity.
    Modes:
      - 'strict': Same account, exact date, exact amount, identical/near-identical payee
      - 'fuzzy' (Default): Same account, date +/- 2 days, exact amount, similar payee/purpose
      - 'relaxed': Same account, date +/- 3 days, exact amount
      - 'cross_account': Across all accounts, date +/- 2 days, exact amount, matching payee
    """
    cur = conn.cursor()

    query = """
        SELECT t.id, t.account_id, a.name as account_name, a.color as account_color,
               t.date, t.amount, t.payee, t.purpose, t.notes,
               t.category_id, c.name as category_name, c.color as category_color, c.icon as category_icon,
               t.is_transfer, t.transfer_account_id, t.is_recurring, t.created_at,
               (SELECT COUNT(*) FROM transaction_labels tl WHERE tl.transaction_id = t.id) as label_count
        FROM transactions t
        JOIN accounts a ON t.account_id = a.id
        LEFT JOIN categories c ON t.category_id = c.id
    """
    params = []
    if account_id and mode != 'cross_account':
        query += " WHERE t.account_id = ?"
        params.append(int(account_id))

    query += " ORDER BY t.account_id, abs(t.amount), t.date"

    cur.execute(query, params)
    rows = cur.fetchall()

    # Group by account and amount (or just amount for cross_account)
    grouped_buckets = {}
    for row in rows:
        r = dict(row)
        amt_key = round(float(r['amount']), 2)
        if mode == 'cross_account':
            key = amt_key
        else:
            key = (r['account_id'], amt_key)
        grouped_buckets.setdefault(key, []).append(r)

    cur.execute("""
        CREATE TABLE IF NOT EXISTS ignored_duplicates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tx1_id INTEGER NOT NULL,
            tx2_id INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(tx1_id, tx2_id),
            FOREIGN KEY (tx1_id) REFERENCES transactions(id) ON DELETE CASCADE,
            FOREIGN KEY (tx2_id) REFERENCES transactions(id) ON DELETE CASCADE
        )
    """)
    cur.execute("SELECT tx1_id, tx2_id FROM ignored_duplicates")
    ignored_pairs = set()
    for row in cur.fetchall():
        ignored_pairs.add((min(row[0], row[1]), max(row[0], row[1])))

    duplicate_groups = []
    total_redundant_txs = 0
    total_redundant_amount = 0.0

    tolerance_days = 0 if mode == 'strict' else (3 if mode == 'relaxed' else 2)

    for bucket_key, txs in grouped_buckets.items():
        if len(txs) < 2:
            continue

        n = len(txs)
        visited = set()

        for i in range(n):
            if i in visited:
                continue

            t1 = txs[i]
            d1 = datetime.strptime(t1['date'], '%Y-%m-%d')
            group = [t1]

            for j in range(i + 1, n):
                if j in visited:
                    continue

                t2 = txs[j]
                if any((min(gt['id'], t2['id']), max(gt['id'], t2['id'])) in ignored_pairs for gt in group):
                    continue

                d2 = datetime.strptime(t2['date'], '%Y-%m-%d')
                day_diff = abs((d2 - d1).days)

                if day_diff > tolerance_days:
                    continue

                p1 = t1['payee'] or ''
                p2 = t2['payee'] or ''
                purp1 = t1['purpose'] or ''
                purp2 = t2['purpose'] or ''

                strong1, weak1 = extract_reference_ids(f'{p1} {purp1}')
                strong2, weak2 = extract_reference_ids(f'{p2} {purp2}')

                # 1. Strong reference ID conflict or match
                if strong1 and strong2:
                    if strong1.isdisjoint(strong2):
                        # Different reference/order numbers -> definitely distinct transactions
                        continue
                    else:
                        shared_ref = ', '.join(list(strong1 & strong2)[:2])
                        match_reason = f"Exakter Betrag & identische Referenznummer ({shared_ref})"
                        group.append(t2)
                        visited.add(j)
                        continue

                # 2. Card timestamp conflict on same date
                if weak1 and weak2 and weak1.isdisjoint(weak2):
                    continue

                # 3. Payee match check
                p_match = payees_match(p1, p2)
                if not p_match and mode != 'cross_account':
                    continue

                agg1 = is_payment_aggregator(p1)
                agg2 = is_payment_aggregator(p2)

                toks1 = extract_meaningful_tokens(purp1)
                toks2 = extract_meaningful_tokens(purp2)

                purp_sim = 1.0
                if toks1 and toks2:
                    purp_sim = len(toks1 & toks2) / len(toks1 | toks2)
                elif purp1 and purp2:
                    n1 = normalize_text(purp1)
                    n2 = normalize_text(purp2)
                    purp_sim = 1.0 if n1 == n2 else (0.7 if (n1 in n2 or n2 in n1) else 0.0)
                elif (purp1 and not purp2) or (purp2 and not purp1):
                    purp_sim = 0.5

                # 4. Aggregators require matching purpose/reference
                if agg1 or agg2:
                    if purp_sim >= 0.6:
                        group.append(t2)
                        visited.add(j)
                        match_reason = f"Gleicher Betrag & übereinstimmender Zahlungszweck (±{day_diff}d)"
                    continue

                # 5. Distinct conflicting purpose tokens
                if toks1 and toks2 and purp_sim < 0.25:
                    continue

                is_dup = False
                match_reason = ""

                if mode == 'strict':
                    if day_diff == 0 and (p_match or (not p1 and not p2)):
                        is_dup = True
                        match_reason = "Exakter Betrag, gleicher Tag & übereinstimmender Empfänger"
                elif mode == 'relaxed':
                    if p_match or day_diff == 0:
                        is_dup = True
                        match_reason = f"Gleicher Betrag, Datum innerhalb von {day_diff} Tag(en)"
                elif mode == 'cross_account':
                    if p_match and day_diff <= 2:
                        is_dup = True
                        match_reason = f"Kontenübergreifend: Gleicher Betrag & übereinstimmender Empfänger ({t1['account_name']} / {t2['account_name']})"
                else:  # fuzzy (default)
                    if day_diff == 0:
                        is_dup = True
                        match_reason = "Gleicher Empfänger, Betrag & gleicher Tag"
                    elif purp_sim >= 0.4:
                        is_dup = True
                        match_reason = f"Gleicher Betrag, Datum ±{day_diff} Tag(e) & ähnlicher Empfänger/Zweck"

                if is_dup:
                    group.append(t2)
                    visited.add(j)

            if len(group) > 1:
                visited.add(i)

                # Determine best transaction to keep:
                # 1. Has category assigned
                # 2. Has labels assigned
                # 3. Has notes
                # 4. Oldest created_at or lowest id
                def score_tx_quality(tx):
                    score = 0
                    if tx.get('category_id'):
                        score += 50
                    if tx.get('label_count', 0) > 0:
                        score += 20
                    if tx.get('notes'):
                        score += 10
                    if tx.get('is_transfer'):
                        score += 10
                    # Slightly favor earlier creation / lower id for consistency
                    score += 1.0 / (1.0 + (tx.get('id') or 1) * 0.0001)
                    return score

                sorted_group = sorted(group, key=score_tx_quality, reverse=True)
                keep_tx = sorted_group[0]
                keep_id = keep_tx['id']

                redundant_in_group = len(group) - 1
                total_redundant_txs += redundant_in_group
                total_redundant_amount += abs(float(t1['amount'])) * redundant_in_group

                # Build group description
                amt_str = f"{float(t1['amount']):.2f} €"
                min_date = min(t['date'] for t in group)
                max_date = max(t['date'] for t in group)
                date_display = min_date if min_date == max_date else f"{min_date} bis {max_date}"
                payee_preview = (t1.get('payee') or (group[1].get('payee') if len(group) > 1 else '') or '').strip()

                duplicate_groups.append({
                    "group_id": f"dup_{t1['account_id']}_{t1['id']}_{len(group)}",
                    "amount": float(t1['amount']),
                    "amount_display": amt_str,
                    "date_display": date_display,
                    "earliest_date": min_date,
                    "latest_date": max_date,
                    "payee_preview": payee_preview,
                    "tx_count": len(group),
                    "redundant_count": redundant_in_group,
                    "account_name": t1['account_name'],
                    "reason": match_reason or f"Gleicher Betrag ({amt_str}), Datum {date_display}",
                    "suggested_keep_id": keep_id,
                    "transactions": group
                })

                if len(duplicate_groups) >= max_groups:
                    break

        if len(duplicate_groups) >= max_groups:
            break

    return {
        "groups": duplicate_groups,
        "total_groups": len(duplicate_groups),
        "total_redundant_transactions": total_redundant_txs,
        "total_redundant_amount": round(total_redundant_amount, 2)
    }


def resolve_duplicates(conn, resolutions, merge_metadata=True):
    """
    Resolves duplicates by keeping the selected transaction and deleting the redundant ones.
    Optionally merges category, notes, and labels from deleted transactions into the kept transaction.
    `resolutions` can be:
      - A list of objects: [{"keep_id": 123, "delete_ids": [124, 125]}, ...]
      - Or simple dict mapping keep_id -> delete_ids
    """
    deleted_count = 0
    merged_count = 0

    cur = conn.cursor()

    for item in resolutions:
        keep_id = item.get("keep_id")
        delete_ids = item.get("delete_ids", [])
        if not delete_ids:
            continue

        # Fetch keep transaction
        cur.execute("SELECT id, category_id, notes FROM transactions WHERE id = ?", (keep_id,))
        keep_tx = cur.fetchone()
        if not keep_tx:
            continue

        keep_dict = dict(keep_tx)
        update_fields = []
        update_params = []

        if merge_metadata:
            # Check if deleted transactions have metadata we want to preserve
            placeholders = ",".join("?" * len(delete_ids))
            cur.execute(f"SELECT id, category_id, notes FROM transactions WHERE id IN ({placeholders})", delete_ids)
            del_rows = cur.fetchall()

            # If keep_id has no category, take the first available from delete_ids
            if not keep_dict.get("category_id"):
                for dr in del_rows:
                    if dr["category_id"]:
                        update_fields.append("category_id = ?")
                        update_params.append(dr["category_id"])
                        break

            # If keep_id has no notes, take notes from delete_ids
            if not keep_dict.get("notes"):
                combined_notes = [dr["notes"].strip() for dr in del_rows if dr["notes"] and dr["notes"].strip()]
                if combined_notes:
                    update_fields.append("notes = ?")
                    update_params.append(" | ".join(combined_notes))

            # Merge labels into keep_id
            for did in delete_ids:
                cur.execute("SELECT label_id, split_ratio FROM transaction_labels WHERE transaction_id = ?", (did,))
                for lbl in cur.fetchall():
                    cur.execute("""
                        INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id, split_ratio)
                        VALUES (?, ?, ?)
                    """, (keep_id, lbl["label_id"], lbl["split_ratio"]))

            if update_fields:
                update_params.append(keep_id)
                cur.execute(f"UPDATE transactions SET {', '.join(update_fields)} WHERE id = ?", update_params)
                merged_count += 1

        # Delete redundant transactions safely
        placeholders = ",".join("?" * len(delete_ids))
        # Clear any transfer references pointing to these transactions
        cur.execute(f"UPDATE transactions SET transfer_tx_id = NULL WHERE transfer_tx_id IN ({placeholders})", delete_ids)
        # Delete from transactions (cascades to transaction_labels)
        cur.execute(f"DELETE FROM transactions WHERE id IN ({placeholders})", delete_ids)
        deleted_count += len(delete_ids)

    conn.commit()
    return {
        "success": True,
        "deleted_count": deleted_count,
        "merged_count": merged_count,
        "message": f"{deleted_count} Dublette(n) erfolgreich bereinigt."
    }


def ignore_duplicate_pairs(conn, tx_ids=None, pairs=None):
    """
    Records false-positive duplicate relationships in `ignored_duplicates`
    so they won't be flagged as duplicates in future checks.
    """
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS ignored_duplicates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tx1_id INTEGER NOT NULL,
            tx2_id INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(tx1_id, tx2_id),
            FOREIGN KEY (tx1_id) REFERENCES transactions(id) ON DELETE CASCADE,
            FOREIGN KEY (tx2_id) REFERENCES transactions(id) ON DELETE CASCADE
        )
    """)

    pair_set = set()
    if tx_ids and len(tx_ids) >= 2:
        import itertools
        clean_ids = [int(x) for x in tx_ids if x is not None]
        for a, b in itertools.combinations(clean_ids, 2):
            if a != b:
                pair_set.add((min(a, b), max(a, b)))

    if pairs:
        for p in pairs:
            if len(p) >= 2 and p[0] is not None and p[1] is not None:
                a, b = int(p[0]), int(p[1])
                if a != b:
                    pair_set.add((min(a, b), max(a, b)))

    inserted = 0
    for a, b in pair_set:
        cur.execute("INSERT OR IGNORE INTO ignored_duplicates (tx1_id, tx2_id) VALUES (?, ?)", (a, b))
        inserted += cur.rowcount

    conn.commit()
    return {
        "success": True,
        "ignored_pairs_count": len(pair_set),
        "newly_ignored": inserted,
        "message": f"{len(pair_set)} Paar(e) erfolgreich als Nicht-Duplikat ignoriert."
    }


def get_category_suggestions_for_uncategorized(conn, account_id=None, search=None, limit=100, offset=0, min_confidence=0):
    """
    Finds all uncategorized transactions (category_id IS NULL) and calculates
    intelligent category suggestions based on:
    1. Active rules from `rules` table
    2. Payee directory from `payees` table
    3. Historical categorized transactions matching payee or significant tokens
    """
    cur = conn.cursor()

    # Load categories lookup
    cur.execute("SELECT id, name, color, icon, type FROM categories")
    categories_by_id = {r["id"]: dict(r) for r in cur.fetchall()}

    # 1. Learn from historical categorized transactions
    cur.execute("""
        SELECT t.payee, t.purpose, t.category_id, t.amount
        FROM transactions t
        WHERE t.category_id IS NOT NULL AND t.category_id != 0
    """)
    hist_txs = cur.fetchall()

    payee_expense_cats = {}
    payee_income_cats = {}
    token_expense_cats = {}
    token_income_cats = {}

    for r in hist_txs:
        c_id = r["category_id"]
        if c_id not in categories_by_id:
            continue
        cat_info = categories_by_id[c_id]
        is_income = (float(r["amount"]) >= 0)

        p_norm = normalize_text(r["payee"])
        if p_norm:
            target_map = payee_income_cats if is_income else payee_expense_cats
            target_map.setdefault(p_norm, Counter())[c_id] += 1

        tokens = extract_meaningful_tokens(f"{r['payee']} {r['purpose']}")
        target_token_map = token_income_cats if is_income else token_expense_cats
        for tok in tokens:
            target_token_map.setdefault(tok, Counter())[c_id] += 1

    # 2. Query uncategorized transactions
    base_query = """
        SELECT t.id, t.account_id, a.name as account_name, a.color as account_color,
               t.date, t.amount, t.payee, t.purpose, t.created_at
        FROM transactions t
        JOIN accounts a ON t.account_id = a.id
        WHERE t.category_id IS NULL OR t.category_id = 0
    """
    params = []
    if account_id:
        base_query += " AND t.account_id = ?"
        params.append(int(account_id))

    if search:
        base_query += " AND (t.payee LIKE ? OR t.purpose LIKE ?)"
        s = f"%{search}%"
        params.extend([s, s])

    # Count total uncategorized
    count_query = f"SELECT COUNT(*) FROM ({base_query})"
    cur.execute(count_query, params)
    total_uncategorized = cur.fetchone()[0]

    # Fetch page
    base_query += " ORDER BY t.date DESC LIMIT ? OFFSET ?"
    params.extend([int(limit), int(offset)])
    cur.execute(base_query, params)
    rows = cur.fetchall()

    results = []
    with_suggestion_count = 0

    for r in rows:
        tx = dict(r)
        amount_val = float(tx["amount"])
        is_income = (amount_val >= 0)
        p_norm = normalize_text(tx["payee"])
        tokens = extract_meaningful_tokens(f"{tx['payee']} {tx['purpose']}")

        suggested_cat_id = None
        confidence = 0
        reason = ""
        source_type = ""
        rule_candidate = None

        # A) Check configured rules in DB
        cat_id_rule, is_trans, labels_rule, trans_acc, _ = apply_rules_to_tx(conn, amount_val, tx["date"], tx["payee"], tx["purpose"])
        if cat_id_rule:
            suggested_cat_id = cat_id_rule
            confidence = 98
            reason = "Treffer durch aktive Erkennungsregel"
            source_type = "rule"

        # B) Check payee directory (payees table)
        if not suggested_cat_id:
            payee_match_id = match_payee(conn, tx["payee"], tx["purpose"])
            if payee_match_id:
                cur.execute("SELECT name, default_category_id FROM payees WHERE id = ?", (payee_match_id,))
                p_row = cur.fetchone()
                if p_row and p_row["default_category_id"]:
                    suggested_cat_id = p_row["default_category_id"]
                    confidence = 95
                    reason = f"Zahlungsempfänger «{p_row['name']}» hat Standardkategorie"
                    source_type = "payee_table"

        # C) Exact normalized payee match in historical transactions
        if not suggested_cat_id and p_norm:
            payee_map = payee_income_cats if is_income else payee_expense_cats
            if p_norm in payee_map:
                counter = payee_map[p_norm]
                top_cat_id, top_count = counter.most_common(1)[0]
                total_for_payee = sum(counter.values())
                ratio = top_count / total_for_payee
                if ratio >= 0.5:
                    suggested_cat_id = top_cat_id
                    confidence = min(96, int(ratio * 90 + min(top_count, 6)))
                    cat_name = categories_by_id.get(top_cat_id, {}).get("name", "Kategorie")
                    reason = f"{top_count} von {total_for_payee} früheren Buchungen dieses Empfängers waren «{cat_name}»"
                    source_type = "historical_payee"
                    # Rule candidate recommendation
                    rule_candidate = {
                        "pattern": tx["payee"].strip(),
                        "match_field": "payee"
                    }

        # D) Fuzzy / Substring payee match
        if not suggested_cat_id and p_norm and len(p_norm) >= 4:
            payee_map = payee_income_cats if is_income else payee_expense_cats
            for past_p, counter in payee_map.items():
                if len(past_p) >= 4 and (past_p in p_norm or p_norm in past_p):
                    top_cat_id, top_count = counter.most_common(1)[0]
                    total_for_payee = sum(counter.values())
                    if (top_count / total_for_payee) >= 0.6:
                        suggested_cat_id = top_cat_id
                        confidence = 82
                        cat_name = categories_by_id.get(top_cat_id, {}).get("name", "Kategorie")
                        reason = f"Ähnlicher früherer Empfänger «{past_p[:30]}» war überwiegend «{cat_name}»"
                        source_type = "similar_payee"
                        rule_candidate = {
                            "pattern": past_p[:30],
                            "match_field": "payee"
                        }
                        break

        # E) Word token correlation in purpose or payee
        if not suggested_cat_id and tokens:
            token_map = token_income_cats if is_income else token_expense_cats
            token_scores = Counter()
            token_evidence = {}

            for tok in tokens:
                if tok in token_map:
                    counter = token_map[tok]
                    total_tok = sum(counter.values())
                    if total_tok >= 2:
                        top_tok_cat, top_tok_cnt = counter.most_common(1)[0]
                        ratio = top_tok_cnt / total_tok
                        if ratio >= 0.65:
                            score = top_tok_cnt * ratio
                            token_scores[top_tok_cat] += score
                            token_evidence[top_tok_cat] = (tok, ratio, top_tok_cnt)

            if token_scores:
                top_cat_id, best_score = token_scores.most_common(1)[0]
                suggested_cat_id = top_cat_id
                tok, ratio, cnt = token_evidence[top_cat_id]
                confidence = min(85, int(50 + min(best_score * 5, 35)))
                cat_name = categories_by_id.get(top_cat_id, {}).get("name", "Kategorie")
                reason = f"Schlagwort «{tok}» deutet zu {int(ratio*100)}% auf «{cat_name}» hin"
                source_type = "keyword"
                rule_candidate = {
                    "pattern": tok,
                    "match_field": "purpose" if tok in normalize_text(tx["purpose"]) else "payee"
                }

        suggestion = None
        if suggested_cat_id and suggested_cat_id in categories_by_id and confidence >= min_confidence:
            cat_obj = categories_by_id[suggested_cat_id]
            suggestion = {
                "category_id": suggested_cat_id,
                "category_name": cat_obj["name"],
                "category_color": cat_obj.get("color", "#64748b"),
                "category_icon": cat_obj.get("icon", "tag"),
                "confidence": confidence,
                "reason": reason,
                "source_type": source_type,
                "rule_candidate": rule_candidate
            }
            with_suggestion_count += 1

        results.append({
            "transaction": tx,
            "suggestion": suggestion
        })

    return {
        "items": results,
        "total_uncategorized": total_uncategorized,
        "with_suggestion_count": with_suggestion_count,
        "page_size": len(results)
    }


def apply_category_assignments(conn, assignments, auto_apply_rules=True):
    """
    Applies category assignments to transactions.
    Optionally creates rules in `rules` table and applies them retroactively.
    Each item in `assignments`:
      {
        "transaction_id": 123,
        "category_id": 5,
        "create_rule": True,
        "rule_pattern": "Rewe",
        "rule_match_field": "payee" # or "purpose", "either"
      }
    """
    cur = conn.cursor()
    updated_count = 0
    rules_created = 0

    for item in assignments:
        tx_id = item.get("transaction_id")
        cat_id = item.get("category_id")
        if not tx_id or not cat_id:
            continue

        cur.execute("UPDATE transactions SET category_id = ? WHERE id = ?", (cat_id, tx_id))
        if cur.rowcount > 0:
            updated_count += 1

        # Check if user opted to create a permanent rule
        if item.get("create_rule"):
            pattern = item.get("rule_pattern", "").strip()
            field = item.get("rule_match_field", "payee")
            if pattern:
                # Check if identical rule already exists
                cur.execute("""
                    SELECT id FROM rules 
                    WHERE match_pattern = ? AND category_id = ? AND match_field = ?
                """, (pattern, cat_id, field))
                existing = cur.fetchone()
                if not existing:
                    rule_name = f"Auto: {pattern[:30]}"
                    cur.execute("""
                        INSERT INTO rules (name, match_field, match_type, match_pattern, category_id, is_active, priority)
                        VALUES (?, ?, 'contains', ?, ?, 1, 0)
                    """, (rule_name, field, pattern, cat_id))
                    rules_created += 1

    conn.commit()

    # If rules were created and auto_apply_rules is enabled, retroactively categorize matching transactions
    retro_updated = 0
    if rules_created > 0 and auto_apply_rules:
        from .rule_engine import retroactively_apply_rules
        res = retroactively_apply_rules(conn, only_uncategorized=True)
        retro_updated = res if isinstance(res, int) else (res.get("updated", 0) if isinstance(res, dict) else 0)

    return {
        "success": True,
        "updated_count": updated_count,
        "rules_created": rules_created,
        "retro_updated": retro_updated,
        "message": f"{updated_count} Buchung(en) kategorisiert" + (f", {rules_created} Regel(n) erstellt" if rules_created else "")
    }


def clean_zero_amount_transactions(conn):
    """
    Finds and deletes transactions with 0,00 € amount.
    """
    cur = conn.cursor()
    cur.execute("SELECT id FROM transactions WHERE abs(amount) < 0.0001")
    rows = cur.fetchall()
    ids = [r["id"] for r in rows]
    if ids:
        placeholders = ",".join("?" * len(ids))
        cur.execute(f"DELETE FROM transaction_labels WHERE transaction_id IN ({placeholders})", ids)
        cur.execute(f"UPDATE transactions SET transfer_tx_id = NULL WHERE transfer_tx_id IN ({placeholders})", ids)
        cur.execute(f"DELETE FROM transactions WHERE id IN ({placeholders})", ids)
        conn.commit()
    return {"deleted_count": len(ids), "message": f"{len(ids)} 0,00 € Buchung(en) gelöscht."}


def get_data_quality_stats(conn):
    """
    Computes overall data quality metrics for the dashboard overview.
    """
    cur = conn.cursor()

    cur.execute("SELECT COUNT(*) FROM transactions")
    total_tx = cur.fetchone()[0]

    if total_tx == 0:
        return {
            "total_transactions": 0,
            "uncategorized_count": 0,
            "duplicate_groups_count": 0,
            "duplicate_tx_count": 0,
            "quality_score": 100,
            "issues_summary": {}
        }

    # Uncategorized count
    cur.execute("SELECT COUNT(*) FROM transactions WHERE category_id IS NULL OR category_id = 0")
    uncat_count = cur.fetchone()[0]

    # Quick duplicate calculation (exact + fuzzy candidates)
    dup_res = find_duplicate_transactions(conn, mode='fuzzy', max_groups=100)
    dup_groups_count = dup_res["total_groups"]
    dup_tx_count = dup_res["total_redundant_transactions"]

    # Zero amount transactions
    cur.execute("SELECT COUNT(*) FROM transactions WHERE abs(amount) < 0.0001")
    zero_amount_count = cur.fetchone()[0]

    # Future transactions (> 30 days in future)
    future_threshold = (datetime.now() + timedelta(days=30)).strftime('%Y-%m-%d')
    cur.execute("SELECT COUNT(*) FROM transactions WHERE date > ?", (future_threshold,))
    future_count = cur.fetchone()[0]

    # Orphan transfers (is_transfer = 1 but transfer_tx_id IS NULL)
    cur.execute("SELECT COUNT(*) FROM transactions WHERE is_transfer = 1 AND transfer_tx_id IS NULL")
    orphan_transfers = cur.fetchone()[0]

    # Calculate overall Data Quality Score (0 to 100%)
    penalty = (uncat_count * 1.0 + dup_tx_count * 2.0 + zero_amount_count * 0.5 + orphan_transfers * 1.5)
    score_ratio = max(0.0, 1.0 - (penalty / max(total_tx, 1)))
    quality_score = int(score_ratio * 100)

    return {
        "total_transactions": total_tx,
        "uncategorized_count": uncat_count,
        "uncategorized_percentage": round((uncat_count / total_tx) * 100, 1),
        "duplicate_groups_count": dup_groups_count,
        "duplicate_tx_count": dup_tx_count,
        "zero_amount_count": zero_amount_count,
        "future_count": future_count,
        "orphan_transfers_count": orphan_transfers,
        "quality_score": quality_score
    }
