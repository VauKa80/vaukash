"""
Rule Engine for automatic categorization, label assignment, and recurring transaction matching.
"""

import re
import json
import calendar
from datetime import datetime
from .database import generate_tx_hash

def check_day_tolerance(tx_date, target_day, tolerance):
    """
    Checks if tx_date (datetime object) falls within tolerance days of target_day (1..31).
    Considers target_day in previous month, current month, and next month to handle
    cross-month date variances (e.g. due date 2nd of month, tx arrived 30th of previous month).
    Returns (matches: bool, min_diff: int).
    """
    if target_day is None or target_day <= 0:
        return True, 0

    tolerance = tolerance if tolerance is not None else 0

    cur_year, cur_month = tx_date.year, tx_date.month
    cur_max_day = calendar.monthrange(cur_year, cur_month)[1]
    
    if cur_month == 1:
        prev_year, prev_month = cur_year - 1, 12
    else:
        prev_year, prev_month = cur_year, cur_month - 1
    prev_max_day = calendar.monthrange(prev_year, prev_month)[1]

    if cur_month == 12:
        next_year, next_month = cur_year + 1, 1
    else:
        next_year, next_month = cur_year, cur_month + 1
    next_max_day = calendar.monthrange(next_year, next_month)[1]

    candidates = [
        datetime(cur_year, cur_month, min(target_day, cur_max_day)),
        datetime(prev_year, prev_month, min(target_day, prev_max_day)),
        datetime(next_year, next_month, min(target_day, next_max_day))
    ]

    diffs = [abs((tx_date - c).days) for c in candidates]
    min_diff = min(diffs)
    return (min_diff <= tolerance), min_diff

def check_text_match(pattern, text_to_check, match_type):
    pattern = (pattern or '').strip()
    if not pattern:
        return True
    text_to_check = text_to_check or ''
    try:
        if match_type == 'contains':
            return pattern.lower() in text_to_check.lower()
        elif match_type == 'exact':
            return pattern.lower() == text_to_check.strip().lower()
        elif match_type == 'regex':
            return bool(re.search(pattern, text_to_check, re.IGNORECASE))
        return True
    except Exception:
        return False

def match_rule(rule, amount, date_str, payee, purpose):
    rule_dict = dict(rule) if hasattr(rule, 'keys') else rule
    field = rule_dict.get('match_field', 'either')
    pattern = (rule_dict.get('match_pattern') or '').strip()
    payee_pattern = (rule_dict.get('payee_pattern') or '').strip()
    purpose_pattern = (rule_dict.get('purpose_pattern') or '').strip()
    match_type = rule_dict.get('match_type', 'contains')

    if field == 'both':
        p_pat = payee_pattern or pattern
        pur_pat = purpose_pattern or pattern
        if p_pat and not check_text_match(p_pat, payee, match_type):
            return False
        if pur_pat and not check_text_match(pur_pat, purpose, match_type):
            return False
    elif field == 'payee':
        p_pat = payee_pattern or pattern
        if p_pat and not check_text_match(p_pat, payee, match_type):
            return False
    elif field == 'purpose':
        pur_pat = purpose_pattern or pattern
        if pur_pat and not check_text_match(pur_pat, purpose, match_type):
            return False
    else: # 'either'
        pat = pattern or payee_pattern or purpose_pattern
        if pat:
            text_to_check = f"{payee or ''} {purpose or ''}"
            if not check_text_match(pat, text_to_check, match_type):
                return False

    # Check if at least one matching criterion is defined
    has_text = bool(pattern or payee_pattern or purpose_pattern)
    has_amount = (rule_dict.get('target_amount') is not None or rule_dict.get('min_amount') is not None or rule_dict.get('max_amount') is not None)
    has_date = (rule_dict.get('day_of_month') is not None)
    if not (has_text or has_amount or has_date):
        return False

    # Amount Match (exact or tolerance %)

    # Amount Match (exact or tolerance %)
    target_amt = rule_dict.get('target_amount')
    if target_amt is not None:
        amount_mode = str(rule_dict.get('amount_mode', 'exact'))
        tolerance_pct = float(amount_mode) if amount_mode in ("5", "10", "15", "20") else 0.0
        
        if tolerance_pct > 0:
            factor = tolerance_pct / 100.0
            if target_amt < 0:
                min_val = target_amt * (1.0 + factor)
                max_val = target_amt * (1.0 - factor)
                if not (min_val <= amount <= max_val):
                    return False
            else:
                abs_amt = abs(amount)
                min_val = abs(target_amt) * (1.0 - factor)
                max_val = abs(target_amt) * (1.0 + factor)
                if not (min_val <= abs_amt <= max_val):
                    return False
        else:
            if target_amt < 0:
                if round(amount, 2) != round(target_amt, 2):
                    return False
            else:
                if round(abs(amount), 2) != round(target_amt, 2):
                    return False

    min_amt = rule_dict.get('min_amount')
    if min_amt is not None and abs(amount) < min_amt:
        return False
    max_amt = rule_dict.get('max_amount')
    if max_amt is not None and abs(amount) > max_amt:
        return False

    # Date Match (day of month)
    day_m = rule_dict.get('day_of_month')
    if day_m is not None and date_str:
        try:
            tx_date = datetime.strptime(date_str, '%Y-%m-%d')
            target_day = day_m
            tolerance = rule_dict.get('day_tolerance') or 0
            day_pass, _ = check_day_tolerance(tx_date, target_day, tolerance)
            if not day_pass:
                return False
        except Exception:
            return False

    return True

def match_recurring_rule(rule, amount, date_str, payee, purpose):
    rule_dict = dict(rule) if hasattr(rule, 'keys') else rule
    field = rule_dict.get('match_field', 'either')
    pattern = (rule_dict.get('match_pattern') or '').strip()
    payee_pattern = (rule_dict.get('payee_pattern') or '').strip()
    purpose_pattern = (rule_dict.get('purpose_pattern') or '').strip()
    match_type = rule_dict.get('match_type', 'contains')

    if field == 'both':
        p_pat = payee_pattern or pattern
        pur_pat = purpose_pattern or pattern
        if p_pat and not check_text_match(p_pat, payee, match_type):
            return False
        if pur_pat and not check_text_match(pur_pat, purpose, match_type):
            return False
    elif field == 'payee':
        p_pat = payee_pattern or pattern
        if p_pat and not check_text_match(p_pat, payee, match_type):
            return False
    elif field == 'purpose':
        pur_pat = purpose_pattern or pattern
        if pur_pat and not check_text_match(pur_pat, purpose, match_type):
            return False
    else: # 'either'
        pat = pattern or payee_pattern or purpose_pattern
        if pat:
            text_to_check = f"{payee or ''} {purpose or ''}"
            if not check_text_match(pat, text_to_check, match_type):
                return False

    # Check if at least one matching criterion is defined
    has_text = bool(pattern or payee_pattern or purpose_pattern)
    has_amount = (rule_dict.get('target_amount') is not None)
    has_date = (rule_dict.get('day_of_month') is not None)
    if not (has_text or has_amount or has_date):
        return False

    target_amt = rule_dict.get('target_amount')
    if target_amt is not None:
        amount_mode = str(rule_dict.get('amount_mode', 'exact'))
        tolerance_pct = float(amount_mode) if amount_mode in ("5", "10", "15", "20") else 0.0
        
        if tolerance_pct > 0:
            factor = tolerance_pct / 100.0
            if target_amt < 0:
                min_val = target_amt * (1.0 + factor)
                max_val = target_amt * (1.0 - factor)
                if not (min_val <= amount <= max_val):
                    return False
            else:
                abs_amt = abs(amount)
                min_val = abs(target_amt) * (1.0 - factor)
                max_val = abs(target_amt) * (1.0 + factor)
                if not (min_val <= abs_amt <= max_val):
                    return False
        else:
            if target_amt < 0:
                if round(amount, 2) != round(target_amt, 2):
                    return False
            else:
                if round(abs(amount), 2) != round(target_amt, 2):
                    return False

    day_m = rule_dict.get('day_of_month')
    if day_m is not None and date_str:
        try:
            tx_date = datetime.strptime(date_str, '%Y-%m-%d')
            target_day = day_m
            tolerance = rule_dict.get('day_tolerance') if rule_dict.get('day_tolerance') is not None else 3
            day_pass, _ = check_day_tolerance(tx_date, target_day, tolerance)
            if not day_pass:
                return False
        except Exception:
            return False

    return True

def explain_rule_match(rule, amount, date_str, payee, purpose):
    rule_dict = dict(rule) if hasattr(rule, 'keys') else rule
    field = rule_dict.get('match_field', 'either')
    pattern = (rule_dict.get('match_pattern') or '').strip()
    payee_pattern = (rule_dict.get('payee_pattern') or '').strip()
    purpose_pattern = (rule_dict.get('purpose_pattern') or '').strip()
    match_type = rule_dict.get('match_type', 'contains')

    checks = []
    overall_match = True

    # 1. Text checks
    if field == 'both':
        p_pat = payee_pattern or pattern
        pur_pat = purpose_pattern or pattern

        if p_pat:
            p_pass = check_text_match(p_pat, payee, match_type)
            checks.append({
                'criterion': 'Empfänger-Muster',
                'passed': p_pass,
                'detail': f"Soll '{p_pat}' ({match_type}) enthalten. Ist-Empfänger: '{payee or ''}'" if p_pass else f"Empfänger '{payee or ''}' enthält nicht das geforderte Muster '{p_pat}' ({match_type})"
            })
            if not p_pass:
                overall_match = False

        if pur_pat:
            pur_pass = check_text_match(pur_pat, purpose, match_type)
            checks.append({
                'criterion': 'Verwendungszweck-Muster',
                'passed': pur_pass,
                'detail': f"Soll '{pur_pat}' ({match_type}) enthalten. Ist-Zweck: '{purpose or ''}'" if pur_pass else f"Verwendungszweck '{purpose or ''}' enthält nicht das geforderte Muster '{pur_pat}' ({match_type})"
            })
            if not pur_pass:
                overall_match = False

    elif field == 'payee':
        p_pat = payee_pattern or pattern
        if p_pat:
            p_pass = check_text_match(p_pat, payee, match_type)
            checks.append({
                'criterion': 'Empfänger-Muster',
                'passed': p_pass,
                'detail': f"Soll '{p_pat}' ({match_type}) enthalten. Ist-Empfänger: '{payee or ''}'" if p_pass else f"Empfänger '{payee or ''}' enthält nicht das geforderte Muster '{p_pat}' ({match_type})"
            })
            if not p_pass:
                overall_match = False

    elif field == 'purpose':
        pur_pat = purpose_pattern or pattern
        if pur_pat:
            pur_pass = check_text_match(pur_pat, purpose, match_type)
            checks.append({
                'criterion': 'Verwendungszweck-Muster',
                'passed': pur_pass,
                'detail': f"Soll '{pur_pat}' ({match_type}) enthalten. Ist-Zweck: '{purpose or ''}'" if pur_pass else f"Verwendungszweck '{purpose or ''}' enthält nicht das geforderte Muster '{pur_pat}' ({match_type})"
            })
            if not pur_pass:
                overall_match = False

    else:  # 'either'
        if pattern:
            text_to_check = f"{payee or ''} {purpose or ''}"
            e_pass = check_text_match(pattern, text_to_check, match_type)
            checks.append({
                'criterion': 'Muster (Empfänger ODER Zweck)',
                'passed': e_pass,
                'detail': f"Text '{text_to_check}' enthält Muster '{pattern}' ({match_type})" if e_pass else f"Weder Empfänger ('{payee or ''}') noch Zweck ('{purpose or ''}') enthalten das Muster '{pattern}' ({match_type})"
            })
            if not e_pass:
                overall_match = False

    if not pattern and not payee_pattern and not purpose_pattern and field != 'both':
        checks.append({
            'criterion': 'Text-Muster',
            'passed': True,
            'detail': 'Kein Textmuster definiert (greift unbegrenzt auf jeden Text)'
        })

    # 2. Target Amount Match
    target_amt = rule_dict.get('target_amount')
    if target_amt is not None:
        amount_mode = str(rule_dict.get('amount_mode', 'exact'))
        tolerance_pct = float(amount_mode) if amount_mode in ("5", "10", "15", "20") else 0.0

        if tolerance_pct > 0:
            factor = tolerance_pct / 100.0
            if target_amt < 0:
                min_val = round(target_amt * (1.0 + factor), 2)
                max_val = round(target_amt * (1.0 - factor), 2)
                amt_pass = (min_val <= amount <= max_val)
                detail = f"Betrag {amount:.2f} € liegt {'innerhalb' if amt_pass else 'außerhalb'} von [{min_val:.2f} €, {max_val:.2f} €] (Ziel: {target_amt:.2f} € ±{tolerance_pct}%)"
            else:
                abs_amt = abs(amount)
                min_val = round(abs(target_amt) * (1.0 - factor), 2)
                max_val = round(abs(target_amt) * (1.0 + factor), 2)
                amt_pass = (min_val <= abs_amt <= max_val)
                detail = f"Betrag |{amount:.2f}| € liegt {'innerhalb' if amt_pass else 'außerhalb'} von [{min_val:.2f} €, {max_val:.2f} €] (Ziel: {target_amt:.2f} € ±{tolerance_pct}%)"
        else:
            if target_amt < 0:
                amt_pass = (round(amount, 2) == round(target_amt, 2))
            else:
                amt_pass = (round(abs(amount), 2) == round(target_amt, 2))
            detail = f"Betrag {amount:.2f} € {'ist exakt gleich' if amt_pass else 'weicht ab von'} Zielbetrag {target_amt:.2f} €"

        checks.append({
            'criterion': 'Zielbetrag & Toleranz',
            'passed': amt_pass,
            'detail': detail
        })
        if not amt_pass:
            overall_match = False

    # 3. Min / Max Amount
    min_amt = rule_dict.get('min_amount')
    if min_amt is not None:
        min_pass = abs(amount) >= min_amt
        checks.append({
            'criterion': 'Mindestbetrag',
            'passed': min_pass,
            'detail': f"Betrag |{amount:.2f}| € >= Mindestbetrag {min_amt:.2f} €" if min_pass else f"Betrag |{amount:.2f}| € ist kleiner als Mindestbetrag {min_amt:.2f} €"
        })
        if not min_pass:
            overall_match = False

    max_amt = rule_dict.get('max_amount')
    if max_amt is not None:
        max_pass = abs(amount) <= max_amt
        checks.append({
            'criterion': 'Maximalbetrag',
            'passed': max_pass,
            'detail': f"Betrag |{amount:.2f}| € <= Maximalbetrag {max_amt:.2f} €" if max_pass else f"Betrag |{amount:.2f}| € überschreitet Maximalbetrag {max_amt:.2f} €"
        })
        if not max_pass:
            overall_match = False

    # 4. Day of Month
    day_m = rule_dict.get('day_of_month')
    if day_m is not None:
        try:
            tx_date = datetime.strptime(date_str, '%Y-%m-%d')
            target_day = day_m
            tolerance = rule_dict.get('day_tolerance') or 0
            day_pass, min_diff = check_day_tolerance(tx_date, target_day, tolerance)
            checks.append({
                'criterion': 'Monatstag & Toleranz',
                'passed': day_pass,
                'detail': f"Buchungstag ({tx_date.strftime('%d.%m.%Y')}) liegt im Toleranzbereich (±{tolerance} Tage von Tag {target_day})" if day_pass else f"Buchungstag ({tx_date.strftime('%d.%m.%Y')}) weicht {min_diff} Tag(e) vom Ziel-Tag {target_day} ab (erlaubte Toleranz: ±{tolerance} Tage)"
            })
            if not day_pass:
                overall_match = False
        except Exception as e:
            checks.append({
                'criterion': 'Monatstag & Toleranz',
                'passed': False,
                'detail': f"Fehler bei Datumsprüfung ('{date_str}'): {e}"
            })
            overall_match = False

    failed_criteria = [c['criterion'] for c in checks if not c['passed']]
    rule_name = rule_dict.get('name', 'Unbenannte Regel')

    if overall_match:
        summary = f"Die Buchung wird von der Regel '{rule_name}' ERKANNT! Alle Kriterien sind erfüllt."
    else:
        summary = f"Die Buchung wird von der Regel '{rule_name}' NICHT ERKANNT. Grund: {', '.join(failed_criteria)} nicht erfüllt."

    return {
        'matched': overall_match,
        'rule_name': rule_name,
        'is_active': bool(rule_dict.get('is_active', 1)),
        'summary': summary,
        'failed_criteria': failed_criteria,
        'checks': checks
    }

def apply_rules_to_tx(conn, amount, date_str, payee, purpose):
    cur = conn.cursor()
    cur.execute("SELECT * FROM rules WHERE is_active = 1 ORDER BY priority DESC, id ASC")
    rules = cur.fetchall()

    for rule in rules:
        if match_rule(rule, amount, date_str, payee, purpose):
            labels = []
            if rule['labels_json']:
                try:
                    labels = json.loads(rule['labels_json'])
                except Exception:
                    labels = []
            transfer_acc = rule['transfer_account_id'] if rule['is_transfer'] else None
            create_counter = rule['create_counterpart'] if rule['is_transfer'] else 0
            return (rule['category_id'], rule['is_transfer'], labels, transfer_acc, create_counter)

    return (None, 0, [], None, 0)

def apply_recurring_rules_to_tx(conn, amount, date_str, payee, purpose):
    cur = conn.cursor()
    cur.execute("SELECT * FROM recurring_rules ORDER BY id ASC")
    rules = cur.fetchall()

    for rule in rules:
        if match_recurring_rule(rule, amount, date_str, payee, purpose):
            return (1, rule['recurrence_interval'])

    return (0, 'monthly')

def ensure_recurring_rule_for_tx(conn, payee, purpose, amount, date_str, recurrence_interval, category_id=None):
    """
    Creates or updates a recurring rule when a transaction is marked as recurring.
    """
    cur = conn.cursor()
    pattern = (payee or purpose or "").strip()
    if not pattern and amount is None:
        return None

    cur.execute("SELECT * FROM recurring_rules")
    rules = cur.fetchall()

    tx_day = 1
    if date_str:
        try:
            tx_day = datetime.strptime(date_str, '%Y-%m-%d').day
        except Exception:
            tx_day = 1

    for r in rules:
        if match_recurring_rule(r, amount, date_str, payee, purpose):
            cur.execute("UPDATE recurring_rules SET recurrence_interval = ?, target_amount = ?, day_of_month = ? WHERE id = ?",
                        (recurrence_interval, amount, tx_day, r['id']))
            conn.commit()
            return r['id']

    rule_name = f"Regelmäßig: {pattern or f'Betrag {amount}€'}"
    cur.execute("""
        INSERT INTO recurring_rules (name, match_field, match_type, match_pattern, target_amount, amount_mode, day_of_month, day_tolerance, recurrence_interval, category_id)
        VALUES (?, 'either', 'contains', ?, ?, '10', ?, 5, ?, ?)
    """, (rule_name, pattern, amount, tx_day, recurrence_interval or 'monthly', category_id))
    conn.commit()
    return cur.lastrowid

def retroactively_apply_rules(conn, only_uncategorized=True):
    cur = conn.cursor()
    # Regeln dürfen NIEMALS Buchungen verändern, die schon eine Kategorie zugewiesen haben!
    cur.execute("""
        SELECT id, account_id, amount, date, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id
        FROM transactions
        WHERE category_id IS NULL OR category_id = 0
    """)
    transactions = cur.fetchall()

    cur.execute("SELECT * FROM rules WHERE is_active = 1 ORDER BY priority DESC, id ASC")
    rules = cur.fetchall()

    updated_count = 0
    with conn:
        for tx in transactions:
            tx_id = tx['id']
            account_id = tx['account_id']
            amount = tx['amount']
            date_str = tx['date']
            payee = tx['payee']
            purpose = tx['purpose']
            old_transfer_tx_id = tx['transfer_tx_id']

            for rule in rules:
                if match_rule(rule, amount, date_str, payee, purpose):
                    changed = False
                    new_cat = rule['category_id']
                    new_transfer = 1 if rule['is_transfer'] else 0
                    new_transfer_acc = rule['transfer_account_id'] if new_transfer else None
                    create_counter = bool(rule['create_counterpart']) if new_transfer else False

                    # Falls Umbuchung mit Gegenbuchung gewünscht
                    new_transfer_tx_id = old_transfer_tx_id
                    if new_transfer and new_transfer_acc and create_counter and new_transfer_acc != account_id and not old_transfer_tx_id:
                        counter_amount = -amount
                        counter_payee = payee
                        counter_purpose = purpose
                        counter_hash = generate_tx_hash(new_transfer_acc, date_str, counter_amount, counter_payee, counter_purpose)

                        try:
                            c_cur = conn.execute("""
                                INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id, hash)
                                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
                            """, (new_transfer_acc, date_str, counter_amount, counter_payee, counter_purpose, new_cat, account_id, tx_id, counter_hash))
                            new_transfer_tx_id = c_cur.lastrowid
                        except Exception:
                            c_cur = conn.execute("""
                                INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id)
                                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
                            """, (new_transfer_acc, date_str, counter_amount, counter_payee, counter_purpose, new_cat, account_id, tx_id))
                            new_transfer_tx_id = c_cur.lastrowid

                    conn.execute("""
                        UPDATE transactions
                        SET category_id = ?, is_transfer = ?, transfer_account_id = ?, transfer_tx_id = ?
                        WHERE id = ?
                    """, (new_cat, new_transfer, new_transfer_acc, new_transfer_tx_id, tx_id))
                    changed = True

                    if rule['labels_json']:
                        try:
                            labels = json.loads(rule['labels_json'])
                            for lid in labels:
                                conn.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id, lid))
                        except Exception:
                            pass
                    if changed:
                        updated_count += 1
                    break
    return updated_count

def apply_rules_to_selected_txs(conn, tx_ids):
    """
    Applies active category rules and recurring rules to selected transactions by ID.
    Explicitly allows re-evaluating and overwriting existing categories of selected transactions.
    """
    if not tx_ids:
        return {
            "updated": 0,
            "category_matches": 0,
            "recurring_matches": 0,
            "total_selected": 0,
            "message": "Keine Buchungen ausgewählt"
        }

    clean_ids = []
    for tid in tx_ids:
        try:
            clean_ids.append(int(tid))
        except (ValueError, TypeError):
            pass

    if not clean_ids:
        return {
            "updated": 0,
            "category_matches": 0,
            "recurring_matches": 0,
            "total_selected": 0,
            "message": "Keine gültigen Buchungs-IDs angegeben"
        }

    cur = conn.cursor()
    placeholders = ",".join("?" * len(clean_ids))
    cur.execute(f"""
        SELECT id, account_id, amount, date, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id, is_recurring, recurrence_interval
        FROM transactions
        WHERE id IN ({placeholders})
    """, clean_ids)
    transactions = cur.fetchall()

    cur.execute("SELECT * FROM rules WHERE is_active = 1 ORDER BY priority DESC, id ASC")
    cat_rules = cur.fetchall()

    cur.execute("SELECT * FROM recurring_rules ORDER BY id ASC")
    rec_rules = cur.fetchall()

    updated_count = 0
    cat_matches = 0
    rec_matches = 0

    with conn:
        for tx in transactions:
            tx_id = tx['id']
            account_id = tx['account_id']
            amount = tx['amount']
            date_str = tx['date']
            payee = tx['payee']
            purpose = tx['purpose']
            old_transfer_tx_id = tx['transfer_tx_id']

            tx_changed = False

            # 1. Apply category rules (overwriting existing category if matched)
            for rule in cat_rules:
                if match_rule(rule, amount, date_str, payee, purpose):
                    new_cat = rule['category_id']
                    new_transfer = 1 if rule['is_transfer'] else 0
                    new_transfer_acc = rule['transfer_account_id'] if new_transfer else None
                    create_counter = bool(rule['create_counterpart']) if new_transfer else False

                    new_transfer_tx_id = old_transfer_tx_id
                    if new_transfer and new_transfer_acc and create_counter and new_transfer_acc != account_id and not old_transfer_tx_id:
                        counter_amount = -amount
                        counter_payee = payee
                        counter_purpose = purpose
                        counter_hash = generate_tx_hash(new_transfer_acc, date_str, counter_amount, counter_payee, counter_purpose)

                        try:
                            c_cur = conn.execute("""
                                INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id, hash)
                                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
                            """, (new_transfer_acc, date_str, counter_amount, counter_payee, counter_purpose, new_cat, account_id, tx_id, counter_hash))
                            new_transfer_tx_id = c_cur.lastrowid
                        except Exception:
                            c_cur = conn.execute("""
                                INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id)
                                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
                            """, (new_transfer_acc, date_str, counter_amount, counter_payee, counter_purpose, new_cat, account_id, tx_id))
                            new_transfer_tx_id = c_cur.lastrowid

                    conn.execute("""
                        UPDATE transactions
                        SET category_id = ?, is_transfer = ?, transfer_account_id = ?, transfer_tx_id = ?
                        WHERE id = ?
                    """, (new_cat, new_transfer, new_transfer_acc, new_transfer_tx_id, tx_id))

                    if rule['labels_json']:
                        try:
                            labels = json.loads(rule['labels_json'])
                            for lid in labels:
                                conn.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id, lid))
                        except Exception:
                            pass

                    cat_matches += 1
                    tx_changed = True
                    break

            # 2. Apply recurring / forecast rules
            for r_rule in rec_rules:
                if match_recurring_rule(r_rule, amount, date_str, payee, purpose):
                    conn.execute("""
                        UPDATE transactions
                        SET is_recurring = 1, recurrence_interval = ?
                        WHERE id = ?
                    """, (r_rule['recurrence_interval'], tx_id))
                    rec_matches += 1
                    tx_changed = True
                    break

            if tx_changed:
                updated_count += 1

    return {
        "updated": updated_count,
        "category_matches": cat_matches,
        "recurring_matches": rec_matches,
        "total_selected": len(clean_ids),
        "message": f"Regeln auf {updated_count} von {len(clean_ids)} Buchungen angewendet ({cat_matches} Kategorie-Regel(n), {rec_matches} Wiederholungs-Regel(n))."
    }

def match_payee(conn, payee, purpose):
    """
    Finds the first matching payee based on regex pattern against payee and purpose.
    Returns the payee dict (or None).
    """
    cur = conn.cursor()
    cur.execute("SELECT * FROM payees ORDER BY id ASC")
    payees = cur.fetchall()

    payee_text = (payee or "").strip()
    purpose_text = (purpose or "").strip()
    if not payee_text and not purpose_text:
        return None

    for p in payees:
        pattern = (p['pattern'] or "").strip()
        if not pattern:
            continue
        try:
            if (payee_text and re.search(pattern, payee_text, re.IGNORECASE)) or \
               (purpose_text and re.search(pattern, purpose_text, re.IGNORECASE)):
                return dict(p)
        except Exception:
            if (payee_text and pattern.lower() in payee_text.lower()) or \
               (purpose_text and pattern.lower() in purpose_text.lower()):
                return dict(p)
    return None

def extract_order_link(order_url_template, order_id_regex, payee, purpose):
    """
    Extracts order ID via order_id_regex against purpose and payee,
    and replaces {id} in order_url_template.
    Returns (order_id, order_url) or (None, None).
    """
    if not order_url_template or not order_id_regex:
        return None, None
    text = f"{payee or ''} {purpose or ''}"
    try:
        m = re.search(order_id_regex, text)
        if m:
            order_id = m.group(1) if m.groups() else m.group(0)
            order_url = order_url_template.replace("{id}", order_id)
            return order_id, order_url
    except Exception:
        pass
    return None, None

def retroactively_apply_payees(conn, only_unlinked=False):
    """
    Retroactively matches payees against transactions.
    If only_unlinked is True, only transactions with payee_id IS NULL are evaluated.
    If a transaction has no category, payee default_category_id is applied as fallback.
    """
    cur = conn.cursor()
    sql = "SELECT id, payee, purpose, category_id, payee_id FROM transactions"
    if only_unlinked:
        sql += " WHERE payee_id IS NULL"
    cur.execute(sql)
    txs = cur.fetchall()

    cur.execute("SELECT * FROM payees ORDER BY id ASC")
    payees = [dict(p) for p in cur.fetchall()]
    if not payees:
        return 0

    updated_count = 0
    with conn:
        for tx in txs:
            payee_text = (tx['payee'] or "").strip()
            purpose_text = (tx['purpose'] or "").strip()
            if not payee_text and not purpose_text:
                continue

            matched_payee = None
            for p in payees:
                pattern = (p['pattern'] or "").strip()
                if not pattern:
                    continue
                try:
                    if (payee_text and re.search(pattern, payee_text, re.IGNORECASE)) or \
                       (purpose_text and re.search(pattern, purpose_text, re.IGNORECASE)):
                        matched_payee = p
                        break
                except Exception:
                    if (payee_text and pattern.lower() in payee_text.lower()) or \
                       (purpose_text and pattern.lower() in purpose_text.lower()):
                        matched_payee = p
                        break

            if matched_payee:
                payee_id = matched_payee['id']
                cat_update = None
                if not tx['category_id'] and matched_payee['default_category_id']:
                    cat_update = matched_payee['default_category_id']

                if tx['payee_id'] != payee_id or (cat_update and tx['category_id'] != cat_update):
                    if cat_update:
                        cur.execute("UPDATE transactions SET payee_id = ?, category_id = ? WHERE id = ?", (payee_id, cat_update, tx['id']))
                    else:
                        cur.execute("UPDATE transactions SET payee_id = ? WHERE id = ?", (payee_id, tx['id']))
                    updated_count += 1

    return updated_count

def retroactively_apply_recurring_rules(conn):
    cur = conn.cursor()
    cur.execute("SELECT id, amount, date, payee, purpose, is_recurring, recurrence_interval FROM transactions")
    transactions = cur.fetchall()

    cur.execute("SELECT * FROM recurring_rules ORDER BY id ASC")
    rules = cur.fetchall()

    updated_count = 0
    with conn:
        for tx in transactions:
            tx_id, amount, date_str, payee, purpose, old_is_rec, old_interval = tx
            for rule in rules:
                if match_recurring_rule(rule, amount, date_str, payee, purpose):
                    if old_is_rec != 1 or old_interval != rule['recurrence_interval']:
                        conn.execute("UPDATE transactions SET is_recurring = 1, recurrence_interval = ? WHERE id = ?",
                                     (rule['recurrence_interval'], tx_id))
                        updated_count += 1
                    break
    return updated_count


def is_recurrence_due_in_month(interval, anchor_ym, target_ym, target_month=None):
    """
    Checks if a recurring rule with a given interval ('monthly', 'quarterly', 'yearly', 'weekly')
    and anchor year-month (YYYY-MM) falls due in target_ym (YYYY-MM or target_year, target_month).
    """
    if not interval or interval in ('monthly', 'weekly'):
        return True
    if not anchor_ym or not target_ym:
        return True
    try:
        anchor_year, anchor_m = map(int, str(anchor_ym)[:7].split('-')[:2])
        if target_month is not None:
            t_year = int(target_ym)
            t_m = int(target_month)
        else:
            t_year, t_m = map(int, str(target_ym)[:7].split('-')[:2])
        diff = (t_year - anchor_year) * 12 + (t_m - anchor_m)
        if interval == 'quarterly':
            return (diff % 3 == 0)
        elif interval == 'yearly':
            return (diff % 12 == 0)
        return True
    except Exception:
        return True


def get_rule_anchor_ym(rule, all_txs=None):
    """
    Determines the anchor YYYY-MM for a recurring rule.
    Searches the most recent matching historical transaction.
    Falls back to token matching, created_at, or current YYYY-MM.
    """
    rule_dict = dict(rule) if hasattr(rule, 'keys') else rule

    if all_txs:
        # 1. Exact match via match_recurring_rule
        for tx in all_txs:
            if match_recurring_rule(rule_dict, tx['amount'], tx['date'], tx['payee'], tx['purpose']):
                return tx['date'][:7]

        # 2. Token fallback matching (handles punctuation and minor formatting variances)
        target_amt = rule_dict.get('target_amount')
        patterns = [
            rule_dict.get('match_pattern') or '',
            rule_dict.get('payee_pattern') or '',
            rule_dict.get('purpose_pattern') or '',
            rule_dict.get('name') or ''
        ]
        raw_text = ' '.join(patterns)
        tokens = set(w.lower() for w in re.findall(r'[a-zA-Z0-9äöüÄÖÜß]{3,}', raw_text))
        tokens -= {'regelmäßig', 'monatlich', 'quartal', 'jährlich', 'betrag'}

        if target_amt is not None and tokens:
            for tx in all_txs:
                tx_amt = tx['amount']
                amt_match = False
                if target_amt < 0 and tx_amt < 0:
                    amt_match = (round(tx_amt, 2) == round(target_amt, 2))
                elif target_amt >= 0 and tx_amt >= 0:
                    amt_match = (round(tx_amt, 2) == round(target_amt, 2))
                elif round(abs(tx_amt), 2) == round(abs(target_amt), 2):
                    amt_match = True

                if amt_match:
                    tx_text = f"{tx['payee'] or ''} {tx['purpose'] or ''}".lower()
                    if any(tok in tx_text for tok in tokens):
                        return tx['date'][:7]

    # 3. Fallback created_at
    if rule_dict.get('created_at'):
        try:
            return rule_dict['created_at'][:7]
        except Exception:
            pass

    return datetime.now().strftime('%Y-%m')


def get_recurring_streams_with_anchors(conn, account_id=None):
    """
    Returns list of recurring streams with normalized fields, category details,
    and anchor_ym for quarterly/yearly intervals.
    If account_id is provided, filters streams to only those that apply to the given account.
    """
    cur = conn.cursor()
    cur.execute("""
        SELECT r.*, c.name as category_name, c.color as category_color, c.icon as category_icon, c.type as category_type,
               p.name as parent_name
        FROM recurring_rules r
        LEFT JOIN categories c ON r.category_id = c.id
        LEFT JOIN categories p ON c.parent_id = p.id
        ORDER BY r.id ASC
    """)
    rules = [dict(r) for r in cur.fetchall()]

    recurring_streams = []

    if rules:
        cur.execute("SELECT id, account_id, date, amount, payee, purpose FROM transactions ORDER BY date DESC")
        all_txs = [dict(t) for t in cur.fetchall()]

        for r in rules:
            # If account_id filter is requested, check if this rule matches transactions in account_id
            if account_id:
                has_account_match = False
                for tx in all_txs:
                    if tx.get('account_id') == int(account_id):
                        if match_recurring_rule(r, tx['amount'], tx['date'], tx['payee'], tx['purpose']):
                            has_account_match = True
                            break
                if not has_account_match:
                    continue

            interval = r.get('recurrence_interval', 'monthly')
            anchor_ym = None
            if interval in ('quarterly', 'yearly'):
                # For anchor finding, if account_id is specified, prioritize or restrict to that account's txs
                cand_txs = [t for t in all_txs if t.get('account_id') == int(account_id)] if account_id else all_txs
                anchor_ym = get_rule_anchor_ym(r, cand_txs)

            title = r.get('payee_pattern') or r.get('match_pattern') or r.get('name') or "Wiederkehrend"
            recurring_streams.append({
                'id': f"rule_{r['id']}",
                'rule_id': r['id'],
                'rule': r,
                'name': r.get('name'),
                'title': title,
                'payee': title,
                'purpose': r.get('purpose_pattern') or "Wiederkehrend",
                'amount': float(r['target_amount'] or 0.0),
                'recurrence_interval': interval,
                'interval': interval,
                'day_of_month': r.get('day_of_month') or 1,
                'anchor_ym': anchor_ym,
                'category_id': r.get('category_id'),
                'category_name': r.get('category_name') or "Ohne Kategorie",
                'category_color': r.get('category_color') or "#94a3b8",
                'category_icon': r.get('category_icon') or "help-circle",
                'category_type': r.get('category_type'),
                'parent_name': r.get('parent_name')
            })
    else:
        fallback_sql = """
            SELECT t.id, t.payee, t.purpose, t.amount, t.recurrence_interval, t.date,
                   t.category_id, c.name as category_name, c.color as category_color, c.icon as category_icon, c.type as category_type,
                   p.name as parent_name
            FROM transactions t
            LEFT JOIN categories c ON t.category_id = c.id
            LEFT JOIN categories p ON c.parent_id = p.id
            WHERE t.is_recurring = 1 AND t.is_transfer = 0
        """
        params = []
        if account_id:
            fallback_sql += " AND t.account_id = ?"
            params.append(account_id)
        fallback_sql += " ORDER BY t.date DESC"

        cur.execute(fallback_sql, params)
        rows = [dict(r) for r in cur.fetchall()]
        seen_keys = set()
        for r in rows:
            norm_name = (r['payee'] or r['purpose'] or '').strip().lower()
            key = (norm_name, r['recurrence_interval'], r['amount'])
            if key not in seen_keys:
                seen_keys.add(key)
                try:
                    dom = int(r['date'].split('-')[2])
                except Exception:
                    dom = 1
                title = r['payee'] or r['purpose'] or "Wiederkehrende Buchung"
                rec_interval = r.get('recurrence_interval', 'monthly')
                recurring_streams.append({
                    'id': f"rec_{len(seen_keys)}",
                    'rule_id': None,
                    'name': title,
                    'title': title,
                    'payee': r['payee'] or title,
                    'purpose': r['purpose'] or "Wiederkehrend",
                    'amount': float(r['amount']),
                    'recurrence_interval': rec_interval,
                    'interval': rec_interval,
                    'day_of_month': dom,
                    'anchor_ym': r['date'][:7] if r.get('date') else None,
                    'category_id': r.get('category_id'),
                    'category_name': r.get('category_name') or "Ohne Kategorie",
                    'category_color': r.get('category_color') or "#94a3b8",
                    'category_icon': r.get('category_icon') or "help-circle",
                    'category_type': r.get('category_type'),
                    'parent_name': r.get('parent_name')
                })

    return recurring_streams


def is_stream_fulfilled(stream_id, day_num, fulfilled_ids):
    """
    Checks if a recurring stream is fulfilled either globally for the period (monthly/quarterly/yearly)
    or specifically for this day/slot (weekly).
    fulfilled_ids is a set of identifiers, which can contain:
      - stream_id (e.g. 'rule_1') -> fulfilled for the entire period
      - f"{stream_id}:{day_num}" -> fulfilled for this specific day slot
    """
    if not fulfilled_ids:
        return False
    if stream_id in fulfilled_ids:
        return True
    if f"{stream_id}:{day_num}" in fulfilled_ids:
        return True
    return False


def get_fulfilled_recurring_stream_ids(conn, ym, account_id=None, recurring_streams=None):
    """
    Finds recurring stream IDs that have already been fulfilled by real transactions
    in the specified year-month `ym` (YYYY-MM).
    Supports 1-to-1 matching: each transaction fulfills at most one recurring stream / slot.
    Returns a set of fulfilled IDs, e.g. {'rule_1', 'rule_2', 'rule_7:4'}.
    """
    if recurring_streams is None:
        recurring_streams = get_recurring_streams_with_anchors(conn, account_id=account_id)
    if not recurring_streams:
        return set()

    # Filter streams that are actually due in ym
    due_streams = []
    for s in recurring_streams:
        interval = s.get('recurrence_interval') or s.get('interval', 'monthly')
        anchor_ym = s.get('anchor_ym')
        if is_recurrence_due_in_month(interval, anchor_ym, ym):
            due_streams.append(s)

    if not due_streams:
        return set()

    # Query real non-transfer transactions in this month
    cur = conn.cursor()
    tx_sql = """
        SELECT id, account_id, date, amount, payee, purpose, is_recurring
        FROM transactions
        WHERE strftime('%Y-%m', date) = ? AND is_transfer = 0
    """
    params = [ym]
    if account_id:
        tx_sql += " AND account_id = ?"
        params.append(account_id)
    tx_sql += " ORDER BY date ASC, id ASC"

    cur.execute(tx_sql, params)
    txs = [dict(r) for r in cur.fetchall()]
    if not txs:
        return set()

    fulfilled_ids = set()
    matched_tx_ids = set()
    matched_stream_slots = set()

    # Pass 1: Strict match using match_recurring_rule (if rule dict present)
    for tx in txs:
        tx_id = tx['id']
        tx_day = int(tx['date'].split('-')[2]) if tx.get('date') else 1

        for s in due_streams:
            sid = s['id']
            interval = s.get('recurrence_interval') or s.get('interval', 'monthly')
            slot_key = (sid, tx_day) if interval == 'weekly' else sid
            if slot_key in matched_stream_slots:
                continue

            rule_dict = s.get('rule')
            if not rule_dict:
                continue

            if match_recurring_rule(rule_dict, tx['amount'], tx['date'], tx['payee'], tx['purpose']):
                matched_tx_ids.add(tx_id)
                matched_stream_slots.add(slot_key)
                if interval == 'weekly':
                    fulfilled_ids.add(f"{sid}:{tx_day}")
                else:
                    fulfilled_ids.add(sid)
                break

    # Pass 2: Relaxed day matching for any remaining transactions & streams in the month
    # Allows for transactions executed earlier/later in the month than the rule's day tolerance,
    # as long as the text pattern and amount match.
    remaining_txs = [t for t in txs if t['id'] not in matched_tx_ids]
    if remaining_txs:
        for tx in remaining_txs:
            tx_id = tx['id']
            tx_day = int(tx['date'].split('-')[2]) if tx.get('date') else 1

            for s in due_streams:
                sid = s['id']
                interval = s.get('recurrence_interval') or s.get('interval', 'monthly')
                slot_key = (sid, tx_day) if interval == 'weekly' else sid
                if slot_key in matched_stream_slots:
                    continue

                rule_dict = s.get('rule')
                if not rule_dict:
                    # Stream without rule dict (e.g. historical fallback stream)
                    stream_payee = (s.get('payee') or s.get('title') or '').lower()
                    stream_purpose = (s.get('purpose') or '').lower()
                    tx_payee = (tx.get('payee') or '').lower()
                    tx_purpose = (tx.get('purpose') or '').lower()
                    target_amt = s.get('amount')
                    tx_amt = tx.get('amount')

                    # Amount check (allow 10% tolerance)
                    amt_match = False
                    if target_amt is not None and tx_amt is not None:
                        if (target_amt < 0 and tx_amt < 0) or (target_amt >= 0 and tx_amt >= 0):
                            diff = abs(abs(tx_amt) - abs(target_amt))
                            if diff <= max(abs(target_amt) * 0.10, 0.05):
                                amt_match = True

                    text_match = False
                    if stream_payee and (stream_payee in tx_payee or stream_payee in tx_purpose):
                        text_match = True
                    elif stream_purpose and (stream_purpose in tx_payee or stream_purpose in tx_purpose):
                        text_match = True

                    if amt_match and text_match:
                        matched_tx_ids.add(tx_id)
                        matched_stream_slots.add(slot_key)
                        if interval == 'weekly':
                            fulfilled_ids.add(f"{sid}:{tx_day}")
                        else:
                            fulfilled_ids.add(sid)
                        break
                    continue

                # Must have at least some pattern defined so we don't match arbitrary transactions
                has_pattern = bool(rule_dict.get('match_pattern') or rule_dict.get('payee_pattern') or rule_dict.get('purpose_pattern'))
                if not has_pattern:
                    continue

                # Temporarily check matching with day_tolerance expanded to 31 days
                relaxed_rule = dict(rule_dict)
                relaxed_rule['day_tolerance'] = 31
                if match_recurring_rule(relaxed_rule, tx['amount'], tx['date'], tx['payee'], tx['purpose']):
                    matched_tx_ids.add(tx_id)
                    matched_stream_slots.add(slot_key)
                    if interval == 'weekly':
                        fulfilled_ids.add(f"{sid}:{tx_day}")
                    else:
                        fulfilled_ids.add(sid)
                    break

    return fulfilled_ids
