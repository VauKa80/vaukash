"""
CSV Parsing and Transaction Importer.
Handles diverse bank formats, delimiters, German/English number notations, and deduplication.
"""

import csv
import io
import re
import json
from datetime import datetime
from .database import generate_tx_hash
from .rule_engine import apply_rules_to_tx, apply_recurring_rules_to_tx, match_payee
from .logger import logger

def detect_delimiter(text):
    sample = "\n".join(text.strip().splitlines()[:15])
    try:
        sniffer = csv.Sniffer()
        dialect = sniffer.sniff(sample, delimiters=";,\t|")
        return dialect.delimiter
    except Exception:
        counts = {';': sample.count(';'), ',': sample.count(','), '\t': sample.count('\t')}
        return max(counts, key=counts.get) if max(counts.values()) > 0 else ';'

def clean_amount(val_str, decimal_sep=','):
    if not val_str:
        return 0.0
    s = str(val_str).strip()
    s = re.sub(r'[€$£\s]', '', s)
    
    if decimal_sep == ',':
        s = s.replace('.', '')
        s = s.replace(',', '.')
    else:
        s = s.replace(',', '')

    try:
        return float(s)
    except ValueError:
        return 0.0

def parse_date(date_str, format_hint=None):
    if not date_str:
        return datetime.today().strftime('%Y-%m-%d')
    s = str(date_str).strip()
    
    candidates = []
    if format_hint:
        candidates.append(format_hint)
    
    candidates.extend([
        '%d.%m.%Y', '%Y-%m-%d', '%d/%m/%Y', '%m/%d/%Y',
        '%d.%m.%y', '%Y/%m/%d', '%d-%m-%Y', '%Y%m%d'
    ])

    for fmt in candidates:
        try:
            return datetime.strptime(s, fmt).strftime('%Y-%m-%d')
        except ValueError:
            continue

    m = re.search(r'(\d{1,2})\.(\d{1,2})\.(\d{4})', s)
    if m:
        d, m, y = m.groups()
        return f"{int(y):04d}-{int(m):02d}-{int(d):02d}"
    
    m = re.search(r'(\d{4})-(\d{1,2})-(\d{1,2})', s)
    if m:
        y, m, d = m.groups()
        return f"{int(y):04d}-{int(m):02d}-{int(d):02d}"

    return datetime.today().strftime('%Y-%m-%d')

def auto_suggest_mapping(headers):
    mapping = {
        'col_date': '',
        'col_payee': '',
        'col_purpose': '',
        'col_amount': '',
        'col_credit': '',
        'col_debit': '',
        'decimal_sep': ','
    }

    date_patterns = ['datum', 'buchungstag', 'buchung', 'buchungsdatum', 'date', 'valuta', 'wertstellung']
    payee_patterns = ['beguenstigter', 'begünstigter', 'auftraggeber', 'empfaenger', 'empfänger', 'name', 'payee', 'partner', 'kontoinhaber']
    purpose_patterns = ['verwendungszweck', 'beschreibung', 'hinweis', 'text', 'purpose', 'description', 'notiz', 'memo']
    amount_patterns = ['betrag', 'amount', 'netto', 'saldo', 'wert']
    credit_patterns = ['haben', 'guthaben', 'credit', 'einnahme', 'plus']
    debit_patterns = ['soll', 'lastschrift', 'debit', 'ausgabe', 'minus']

    for p in date_patterns:
        match = next((h for h in headers if p in h.lower()), None)
        if match:
            mapping['col_date'] = match
            break

    for p in payee_patterns:
        match = next((h for h in headers if p in h.lower()), None)
        if match:
            mapping['col_payee'] = match
            break

    for p in purpose_patterns:
        match = next((h for h in headers if p in h.lower()), None)
        if match:
            mapping['col_purpose'] = match
            break

    for p in amount_patterns:
        match = next((h for h in headers if p in h.lower()), None)
        if match:
            mapping['col_amount'] = match
            break

    for p in credit_patterns:
        match = next((h for h in headers if p in h.lower()), None)
        if match:
            mapping['col_credit'] = match
            break

    for p in debit_patterns:
        match = next((h for h in headers if p in h.lower()), None)
        if match:
            mapping['col_debit'] = match
            break

    return mapping

def preview_csv(conn, csv_text, account_id=None, delimiter=None, date_format=None, decimal_sep=None):
    if not csv_text or not csv_text.strip():
        return {"error": "CSV-Inhalt ist leer"}

    lines = csv_text.strip().splitlines()
    cleaned_lines = [l for l in lines if l.strip()]

    if not cleaned_lines:
        return {"error": "Keine gültigen Zeilen gefunden"}

    # Load account's saved import mapping if account_id provided
    saved_mapping = {}
    if account_id and conn:
        try:
            cur = conn.cursor()
            cur.execute("SELECT import_mapping_json FROM accounts WHERE id = ?", (account_id,))
            row = cur.fetchone()
            if row and row['import_mapping_json']:
                saved_mapping = json.loads(row['import_mapping_json'])
        except Exception:
            pass

    # Use delimiter from param, or from saved account mapping, or auto-detect
    if not delimiter or delimiter == 'auto':
        if saved_mapping.get('delimiter'):
            delimiter = saved_mapping.get('delimiter')
        else:
            delimiter = detect_delimiter(csv_text)

    reader = csv.reader(cleaned_lines, delimiter=delimiter)
    all_rows = list(reader)
    if not all_rows:
        return {"error": "Konnte CSV nicht einlesen"}

    headers = [h.strip() for h in all_rows[0]]
    suggested_mapping = auto_suggest_mapping(headers)

    if saved_mapping:
        for k in ['col_date', 'col_payee', 'col_purpose', 'col_amount', 'col_credit', 'col_debit']:
            val = saved_mapping.get(k)
            if val and val in headers:
                suggested_mapping[k] = val

        if not decimal_sep and saved_mapping.get('decimal_sep'):
            decimal_sep = saved_mapping.get('decimal_sep')
        if not date_format and saved_mapping.get('date_format'):
            date_format = saved_mapping.get('date_format')

    sample_rows = []
    for row in all_rows[1:6]:
        row_dict = {}
        for idx, col_name in enumerate(headers):
            row_dict[col_name] = row[idx] if idx < len(row) else ""
        sample_rows.append(row_dict)

    return {
        "delimiter": delimiter,
        "decimal_sep": decimal_sep or ",",
        "date_format": date_format or "%d.%m.%Y",
        "headers": headers,
        "suggested_mapping": suggested_mapping,
        "sample_rows": sample_rows,
        "total_lines": len(all_rows) - 1
    }

def execute_import(conn, account_id, csv_text, mapping):
    """
    Parses and commits transactions into the database.
    Saves account-specific CSV column mapping.
    Deduplicates strictly by date, payee, purpose, and amount.
    """
    delimiter = mapping.get('delimiter') or detect_delimiter(csv_text)
    if delimiter == 'auto':
        delimiter = detect_delimiter(csv_text)
    decimal_sep = mapping.get('decimal_sep', ',')
    date_format = mapping.get('date_format', None)

    col_date = mapping.get('col_date')
    col_payee = mapping.get('col_payee')
    col_purpose = mapping.get('col_purpose')
    col_amount = mapping.get('col_amount')
    col_credit = mapping.get('col_credit')
    col_debit = mapping.get('col_debit')

    # Save mapping for this account
    try:
        cur = conn.cursor()
        cur.execute("UPDATE accounts SET import_mapping_json = ? WHERE id = ?", (json.dumps(mapping), account_id))
        conn.commit()
    except Exception as e:
        logger.warning("Import-Spaltenzuordnung für Konto %s konnte nicht gespeichert werden: %s", account_id, e)

    logger.info("CSV-Import für Konto-ID %s gestartet (Trennzeichen: '%s', Datumsformat: '%s')", account_id, delimiter, date_format)

    # Build existing hash set for deduplication against current account data
    cur = conn.cursor()
    cur.execute("SELECT id, date, amount, payee, purpose, hash FROM transactions WHERE account_id = ?", (account_id,))
    existing_hashes = set()
    for r in cur.fetchall():
        if r['hash']:
            existing_hashes.add(r['hash'])
        # Also include freshly computed hash for existing rows
        computed_h = generate_tx_hash(account_id, r['date'], r['amount'], r['payee'], r['purpose'])
        existing_hashes.add(computed_h)

    # Also include original hashes from split transactions to avoid re-importing the original
    cur.execute("SELECT original_hash FROM split_originals WHERE account_id = ?", (account_id,))
    for r in cur.fetchall():
        if r['original_hash']:
            existing_hashes.add(r['original_hash'])

    reader = csv.DictReader(csv_text.strip().splitlines(), delimiter=delimiter)
    
    imported = 0
    duplicates = 0
    categorized = 0
    errors = []

    with conn:
        for idx, row in enumerate(reader, start=2):
            try:
                date_raw = row.get(col_date, '') if col_date else ''
                date_val = parse_date(date_raw, date_format)

                payee = row.get(col_payee, '').strip() if col_payee else ''
                purpose = row.get(col_purpose, '').strip() if col_purpose else ''

                amount = 0.0
                if col_amount and col_amount in row:
                    amount = clean_amount(row[col_amount], decimal_sep)
                elif col_credit or col_debit:
                    credit = clean_amount(row.get(col_credit, 0), decimal_sep)
                    debit = clean_amount(row.get(col_debit, 0), decimal_sep)
                    amount = credit - abs(debit) if credit else -abs(debit)

                if amount == 0.0 and not payee and not purpose:
                    continue

                tx_hash = generate_tx_hash(account_id, date_val, amount, payee, purpose)

                # Strict Deduplication Check
                if tx_hash in existing_hashes:
                    duplicates += 1
                    continue

                # Apply category rules & recurring rules
                category_id, is_transfer, label_ids, transfer_account_id, create_counterpart = apply_rules_to_tx(conn, amount, date_val, payee, purpose)
                is_rec, rec_interval = apply_recurring_rules_to_tx(conn, amount, date_val, payee, purpose)

                # Match payee & fallback category
                matched_payee = match_payee(conn, payee, purpose)
                payee_id = matched_payee['id'] if matched_payee else None
                if not category_id and matched_payee and matched_payee['default_category_id']:
                    category_id = matched_payee['default_category_id']

                if category_id:
                    categorized += 1

                cur.execute("""
                    INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, is_recurring, recurrence_interval, hash, payee_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (account_id, date_val, amount, payee, purpose, category_id, is_transfer, transfer_account_id if is_transfer else None, is_rec, rec_interval, tx_hash, payee_id))
                tx_id = cur.lastrowid

                # Handle counterpart transaction if enabled in rule
                if is_transfer and transfer_account_id and create_counterpart and int(transfer_account_id) != int(account_id):
                    counter_amount = -amount
                    counter_payee = payee
                    counter_purpose = purpose
                    counter_hash = generate_tx_hash(transfer_account_id, date_val, counter_amount, counter_payee, counter_purpose)
                    try:
                        cur.execute("""
                            INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id, is_recurring, recurrence_interval, hash, payee_id)
                            VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
                        """, (transfer_account_id, date_val, counter_amount, counter_payee, counter_purpose, category_id, account_id, tx_id, is_rec, rec_interval, counter_hash, payee_id))
                        counter_id = cur.lastrowid
                        cur.execute("UPDATE transactions SET transfer_tx_id = ? WHERE id = ?", (counter_id, tx_id))
                        existing_hashes.add(counter_hash)
                    except Exception:
                        pass

                # Remember hash for deduplication within the same import file
                existing_hashes.add(tx_hash)

                # Assign labels
                for lid in label_ids:
                    cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id, lid))

                imported += 1
            except Exception as e:
                errors.append(f"Zeile {idx}: {str(e)}")

    logger.info("CSV-Import für Konto-ID %s beendet: %d importiert, %d Duplikate übersprungen, %d kategorisiert%s",
                account_id, imported, duplicates, categorized, f", {len(errors)} Fehler" if errors else "")
    if errors:
        logger.warning("CSV-Import Warnungen (%d Zeilenfehler): %s", len(errors), "; ".join(errors[:3]))

    return {
        "imported": imported,
        "duplicates": duplicates,
        "categorized": categorized,
        "errors": errors[:10]
    }
