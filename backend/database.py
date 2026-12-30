"""
Database layer for VauKash.
Handles SQLite connection, schema migrations, and initial seeds.
"""

import sqlite3
import os
import hashlib
import re
from datetime import datetime

DB_PATH = os.environ.get("DB_PATH", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "vaukash.db"))

def get_db():
    db_abs_path = os.path.abspath(DB_PATH)
    db_dir = os.path.dirname(db_abs_path)
    if db_dir:
        try:
            os.makedirs(db_dir, exist_ok=True)
        except Exception as e:
            print(f"[WARN] konnte Verzeichnis '{db_dir}' nicht direkt erstellen: {e}")

    try:
        conn = sqlite3.connect(db_abs_path, timeout=30.0)
    except sqlite3.OperationalError as e:
        if db_dir and not os.access(db_dir, os.W_OK):
            raise PermissionError(
                f"Keine Schreibrechte für das Datenbankverzeichnis '{db_dir}'. "
                f"Bitte stellen Sie sicher, dass das Verzeichnis auf dem Host existiert und Schreibrechte besitzt."
            ) from e
        raise e

    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    
    # Enable WAL mode if supported, otherwise fall back to DELETE
    try:
        conn.execute("PRAGMA journal_mode = WAL")
    except sqlite3.OperationalError:
        try:
            conn.execute("PRAGMA journal_mode = DELETE")
        except Exception:
            pass

    return conn

def init_db_connection(conn):
    with conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            account_type TEXT NOT NULL DEFAULT 'checking', -- checking, savings, credit, loan, cash, paypal
            initial_balance REAL NOT NULL DEFAULT 0.0,
            currency TEXT NOT NULL DEFAULT 'EUR',
            color TEXT NOT NULL DEFAULT '#3b82f6',
            icon TEXT NOT NULL DEFAULT 'landmark',
            include_in_net_worth INTEGER NOT NULL DEFAULT 1, -- 1: count in total net worth, 0: separate/loan tracking
            import_mapping_json TEXT DEFAULT '{}', -- Saved CSV import column mapping for this account
            fints_blz TEXT DEFAULT '',
            fints_server TEXT DEFAULT '',
            fints_user_id TEXT DEFAULT '',
            fints_pin_enc TEXT DEFAULT '',
            fints_iban TEXT DEFAULT '',
            fints_tan_medium TEXT DEFAULT '',
            fints_secfunc TEXT DEFAULT '',
            fints_last_sync TIMESTAMP DEFAULT NULL,
            fints_data BLOB DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'expense', -- 'expense' or 'income'
            icon TEXT NOT NULL DEFAULT 'tag',
            color TEXT NOT NULL DEFAULT '#6b7280',
            is_transfer INTEGER NOT NULL DEFAULT 0,
            parent_id INTEGER DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS labels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            color TEXT NOT NULL DEFAULT '#8b5cf6',
            is_person INTEGER NOT NULL DEFAULT 0, -- 1 if this represents a person for settlement
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS payees (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            pattern TEXT NOT NULL,
            default_category_id INTEGER DEFAULT NULL,
            order_url_template TEXT DEFAULT '',
            order_id_regex TEXT DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (default_category_id) REFERENCES categories(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id INTEGER NOT NULL,
            date TEXT NOT NULL, -- YYYY-MM-DD
            amount REAL NOT NULL, -- negative for expense, positive for income
            payee TEXT NOT NULL DEFAULT '',
            purpose TEXT NOT NULL DEFAULT '',
            category_id INTEGER,
            is_transfer INTEGER NOT NULL DEFAULT 0,
            transfer_account_id INTEGER DEFAULT NULL,
            transfer_tx_id INTEGER DEFAULT NULL,
            is_recurring INTEGER NOT NULL DEFAULT 0,
            recurrence_interval TEXT DEFAULT 'monthly', -- weekly, monthly, quarterly, yearly
            notes TEXT DEFAULT '',
            hash TEXT UNIQUE, -- sha256 of core fields for deduplication
            payee_id INTEGER DEFAULT NULL,
            split_parent_id INTEGER DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
            FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
            FOREIGN KEY (transfer_account_id) REFERENCES accounts(id) ON DELETE SET NULL,
            FOREIGN KEY (transfer_tx_id) REFERENCES transactions(id) ON DELETE SET NULL,
            FOREIGN KEY (payee_id) REFERENCES payees(id) ON DELETE SET NULL,
            FOREIGN KEY (split_parent_id) REFERENCES split_originals(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS transaction_labels (
            transaction_id INTEGER NOT NULL,
            label_id INTEGER NOT NULL,
            split_ratio REAL NOT NULL DEFAULT 1.0,
            PRIMARY KEY (transaction_id, label_id),
            FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
            FOREIGN KEY (label_id) REFERENCES labels(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            match_field TEXT NOT NULL DEFAULT 'either', -- 'payee', 'purpose', 'either'
            match_type TEXT NOT NULL DEFAULT 'contains', -- 'contains', 'exact', 'regex'
            match_pattern TEXT NOT NULL DEFAULT '',
            category_id INTEGER,
            is_transfer INTEGER NOT NULL DEFAULT 0,
            transfer_account_id INTEGER DEFAULT NULL,
            create_counterpart INTEGER NOT NULL DEFAULT 0,
            is_active INTEGER NOT NULL DEFAULT 1,
            labels_json TEXT DEFAULT '[]', -- JSON array of label IDs to assign
            target_amount REAL DEFAULT NULL,
            amount_mode TEXT DEFAULT 'exact',
            min_amount REAL DEFAULT NULL,
            max_amount REAL DEFAULT NULL,
            day_of_month INTEGER DEFAULT NULL,
            day_tolerance INTEGER DEFAULT 0,
            priority INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
            FOREIGN KEY (transfer_account_id) REFERENCES accounts(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS recurring_rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            match_field TEXT NOT NULL DEFAULT 'either', -- 'payee', 'purpose', 'either'
            match_type TEXT NOT NULL DEFAULT 'contains', -- 'contains', 'exact', 'regex'
            match_pattern TEXT NOT NULL DEFAULT '',
            target_amount REAL DEFAULT NULL,
            amount_mode TEXT DEFAULT 'exact',
            day_of_month INTEGER DEFAULT NULL,
            day_tolerance INTEGER DEFAULT 3,
            recurrence_interval TEXT NOT NULL DEFAULT 'monthly', -- 'weekly', 'monthly', 'quarterly', 'yearly'
            category_id INTEGER DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS import_profiles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            delimiter TEXT NOT NULL DEFAULT ';',
            date_format TEXT NOT NULL DEFAULT '%d.%m.%Y',
            decimal_sep TEXT NOT NULL DEFAULT ',',
            col_date TEXT NOT NULL,
            col_payee TEXT NOT NULL,
            col_purpose TEXT NOT NULL,
            col_amount TEXT NOT NULL,
            col_credit TEXT DEFAULT '',
            col_debit TEXT DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS saved_filters (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            period TEXT NOT NULL DEFAULT 'all',
            start_date TEXT DEFAULT '',
            end_date TEXT DEFAULT '',
            account_id INTEGER DEFAULT NULL,
            category_ids_json TEXT DEFAULT '[]',
            label_ids_json TEXT DEFAULT '[]',
            search TEXT DEFAULT '',
            amount REAL DEFAULT NULL,
            amount_mode TEXT DEFAULT 'exact',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS budgets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            category_id INTEGER NOT NULL UNIQUE,
            amount REAL NOT NULL DEFAULT 0.0,
            period TEXT NOT NULL DEFAULT 'monthly',
            rollover_enabled INTEGER NOT NULL DEFAULT 0,
            rollover_start_date TEXT DEFAULT NULL,
            initial_balance REAL NOT NULL DEFAULT 0.0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS amortization_plans (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            total_amount REAL NOT NULL,
            interest_rate REAL NOT NULL DEFAULT 0.0,
            interest_type TEXT NOT NULL DEFAULT 'monthly', -- 'monthly' or 'yearly'
            num_installments INTEGER NOT NULL,
            start_date TEXT NOT NULL,
            frequency TEXT NOT NULL DEFAULT 'monthly',
            category_id INTEGER DEFAULT NULL,
            account_id INTEGER DEFAULT NULL,
            notes TEXT DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
            FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS amortization_installments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            plan_id INTEGER NOT NULL,
            installment_number INTEGER NOT NULL,
            due_date TEXT NOT NULL,
            amount REAL NOT NULL,
            principal_amount REAL NOT NULL,
            interest_amount REAL NOT NULL DEFAULT 0.0,
            remaining_balance REAL NOT NULL DEFAULT 0.0,
            transaction_id INTEGER DEFAULT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            notes TEXT DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (plan_id) REFERENCES amortization_plans(id) ON DELETE CASCADE,
            FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS ignored_duplicates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tx1_id INTEGER NOT NULL,
            tx2_id INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(tx1_id, tx2_id),
            FOREIGN KEY (tx1_id) REFERENCES transactions(id) ON DELETE CASCADE,
            FOREIGN KEY (tx2_id) REFERENCES transactions(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS split_originals (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            original_hash TEXT UNIQUE NOT NULL,
            account_id INTEGER NOT NULL,
            date TEXT NOT NULL,
            amount REAL NOT NULL,
            payee TEXT NOT NULL DEFAULT '',
            purpose TEXT NOT NULL DEFAULT '',
            category_id INTEGER DEFAULT NULL,
            notes TEXT DEFAULT '',
            payee_id INTEGER DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
            FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
            FOREIGN KEY (payee_id) REFERENCES payees(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS report_presets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            label_ids_json TEXT DEFAULT '[]',
            category_ids_json TEXT DEFAULT '[]',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        -- Performance Indexes
        CREATE INDEX IF NOT EXISTS idx_transactions_account_date ON transactions(account_id, date DESC);
        CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date DESC);
        CREATE INDEX IF NOT EXISTS idx_transactions_category_date ON transactions(category_id, date);
        CREATE INDEX IF NOT EXISTS idx_tx_labels_label_id ON transaction_labels(label_id);
        CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);
        CREATE INDEX IF NOT EXISTS idx_amort_installments_plan ON amortization_installments(plan_id);
        CREATE INDEX IF NOT EXISTS idx_amort_installments_tx ON amortization_installments(transaction_id);
        """)

        # Migration check: ensure import_mapping_json exists in accounts
        cur = conn.cursor()
        cur.execute("PRAGMA table_info(accounts)")
        acc_columns = [col[1] for col in cur.fetchall()]
        if "import_mapping_json" not in acc_columns:
            cur.execute("ALTER TABLE accounts ADD COLUMN import_mapping_json TEXT DEFAULT '{}'")

        if "include_in_net_worth" not in acc_columns:
            cur.execute("ALTER TABLE accounts ADD COLUMN include_in_net_worth INTEGER NOT NULL DEFAULT 1")

        # FinTS integration columns for accounts
        fints_cols = [
            ("fints_blz", "TEXT DEFAULT ''"),
            ("fints_server", "TEXT DEFAULT ''"),
            ("fints_user_id", "TEXT DEFAULT ''"),
            ("fints_pin_enc", "TEXT DEFAULT ''"),
            ("fints_iban", "TEXT DEFAULT ''"),
            ("fints_tan_medium", "TEXT DEFAULT ''"),
            ("fints_secfunc", "TEXT DEFAULT ''"),
            ("fints_last_sync", "TIMESTAMP DEFAULT NULL"),
            ("fints_data", "BLOB DEFAULT NULL")
        ]
        for f_name, f_type in fints_cols:
            if f_name not in acc_columns:
                cur.execute(f"ALTER TABLE accounts ADD COLUMN {f_name} {f_type}")

        # Security/Consistency: PINs are no longer stored persistently
        if "fints_pin_enc" in acc_columns:
            cur.execute("UPDATE accounts SET fints_pin_enc = '' WHERE fints_pin_enc != ''")

        # Migration check: ensure parent_id exists in categories
        cur.execute("PRAGMA table_info(categories)")
        cat_columns = [col[1] for col in cur.fetchall()]
        if "parent_id" not in cat_columns:
            cur.execute("ALTER TABLE categories ADD COLUMN parent_id INTEGER DEFAULT NULL REFERENCES categories(id) ON DELETE CASCADE")

        # Migration: Add new rule columns
        cur.execute("PRAGMA table_info(rules)")
        rule_cols = [col[1] for col in cur.fetchall()]
        if "is_active" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1")
        if "transfer_account_id" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN transfer_account_id INTEGER DEFAULT NULL")
        if "create_counterpart" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN create_counterpart INTEGER NOT NULL DEFAULT 0")
        if "min_amount" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN min_amount REAL DEFAULT NULL")
        if "max_amount" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN max_amount REAL DEFAULT NULL")
        if "target_amount" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN target_amount REAL DEFAULT NULL")
        if "amount_mode" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN amount_mode TEXT DEFAULT 'exact'")
        if "day_of_month" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN day_of_month INTEGER DEFAULT NULL")
        if "day_tolerance" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN day_tolerance INTEGER DEFAULT 0")
        if "payee_pattern" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN payee_pattern TEXT DEFAULT ''")
        if "purpose_pattern" not in rule_cols:
            cur.execute("ALTER TABLE rules ADD COLUMN purpose_pattern TEXT DEFAULT ''")

        cur.execute("PRAGMA table_info(recurring_rules)")
        rec_rule_cols = [col[1] for col in cur.fetchall()]
        if "payee_pattern" not in rec_rule_cols:
            cur.execute("ALTER TABLE recurring_rules ADD COLUMN payee_pattern TEXT DEFAULT ''")
        if "purpose_pattern" not in rec_rule_cols:
            cur.execute("ALTER TABLE recurring_rules ADD COLUMN purpose_pattern TEXT DEFAULT ''")

        cur.execute("PRAGMA table_info(amortization_plans)")
        amort_cols = [col[1] for col in cur.fetchall()]
        if "interest_type" not in amort_cols:
            cur.execute("ALTER TABLE amortization_plans ADD COLUMN interest_type TEXT NOT NULL DEFAULT 'monthly'")

        # Migration check: ensure amount & amount_mode exist in saved_filters
        cur.execute("PRAGMA table_info(saved_filters)")
        sf_columns = [col[1] for col in cur.fetchall()]
        if "amount" not in sf_columns:
            cur.execute("ALTER TABLE saved_filters ADD COLUMN amount REAL DEFAULT NULL")
        if "amount_mode" not in sf_columns:
            cur.execute("ALTER TABLE saved_filters ADD COLUMN amount_mode TEXT DEFAULT 'exact'")

        # Migration check: ensure is_recurring & recurrence_interval exist in transactions
        cur.execute("PRAGMA table_info(transactions)")
        tx_cols = [col[1] for col in cur.fetchall()]
        if "is_recurring" not in tx_cols:
            cur.execute("ALTER TABLE transactions ADD COLUMN is_recurring INTEGER NOT NULL DEFAULT 0")
        if "recurrence_interval" not in tx_cols:
            cur.execute("ALTER TABLE transactions ADD COLUMN recurrence_interval TEXT DEFAULT 'monthly'")

        if "payee_id" not in tx_cols:
            cur.execute("ALTER TABLE transactions ADD COLUMN payee_id INTEGER DEFAULT NULL REFERENCES payees(id) ON DELETE SET NULL")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_transactions_payee_id ON transactions(payee_id)")

        if "split_parent_id" not in tx_cols:
            cur.execute("ALTER TABLE transactions ADD COLUMN split_parent_id INTEGER DEFAULT NULL REFERENCES split_originals(id) ON DELETE SET NULL")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_transactions_split_parent ON transactions(split_parent_id)")

        if "transfer_tx_id" not in tx_cols:
            cur.execute("ALTER TABLE transactions ADD COLUMN transfer_tx_id INTEGER DEFAULT NULL REFERENCES transactions(id) ON DELETE SET NULL")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_transactions_transfer_tx ON transactions(transfer_tx_id)")

        # Migration check: ensure rollover columns exist in budgets
        cur.execute("PRAGMA table_info(budgets)")
        bud_cols = [col[1] for col in cur.fetchall()]
        if "rollover_enabled" not in bud_cols:
            cur.execute("ALTER TABLE budgets ADD COLUMN rollover_enabled INTEGER NOT NULL DEFAULT 0")
        if "rollover_start_date" not in bud_cols:
            cur.execute("ALTER TABLE budgets ADD COLUMN rollover_start_date TEXT DEFAULT NULL")
        if "initial_balance" not in bud_cols:
            cur.execute("ALTER TABLE budgets ADD COLUMN initial_balance REAL NOT NULL DEFAULT 0.0")

        # Ensure default payees (e.g. Amazon) exist
        seed_default_payees_if_needed(conn)

        if "hash" not in tx_cols:
            cur.execute("ALTER TABLE transactions ADD COLUMN hash TEXT DEFAULT NULL")
            cur.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_hash ON transactions(hash)")

        # Ensure all transactions have valid deduplication hashes
        cur.execute("SELECT id, account_id, date, amount, payee, purpose FROM transactions WHERE hash IS NULL")
        missing_hashes = cur.fetchall()
        for r in missing_hashes:
            h = generate_tx_hash(r['account_id'], r['date'], r['amount'], r['payee'], r['purpose'])
            try:
                cur.execute("UPDATE transactions SET hash = ? WHERE id = ?", (h, r['id']))
            except Exception:
                pass

        # Reset is_person flag on labels (person-split feature removed)
        try:
            conn.execute("UPDATE labels SET is_person = 0 WHERE is_person != 0")
        except Exception:
            pass

        # Populate default entries (accounts, categories, rules, profiles) if database is empty
        seed_defaults(conn)


def init_db():
    conn = get_db()
    init_db_connection(conn)
    conn.close()

def seed_default_payees_if_needed(conn):
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) FROM payees WHERE pattern = 'amazon' OR name = 'Amazon'")
    if cur.fetchone()[0] == 0:
        cur.execute("""
            INSERT INTO payees (name, pattern, default_category_id, order_url_template, order_id_regex)
            VALUES (?, ?, NULL, ?, ?)
        """, ('Amazon', 'amazon', 'https://www.amazon.de/gp/your-account/order-details?orderID={id}', r'\b(\d{3}-\d{7}-\d{7})\b'))

def seed_default_subcategories_if_needed(conn):
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) FROM categories WHERE parent_id IS NOT NULL")
    if cur.fetchone()[0] > 0:
        return

    cur.execute("SELECT id, name, type, color, icon FROM categories WHERE parent_id IS NULL")
    parents = {r['name']: dict(r) for r in cur.fetchall()}

    subcategories_map = {
        'Lebensmittel & Haushalt': [
            ('Supermarkt & Discounter', 'shopping-cart'),
            ('Drogerie & Hygiene', 'sparkles'),
            ('Bäckerei & Wochenmarkt', 'croissant')
        ],
        'Wohnen & Miete': [
            ('Miete / Kredit', 'home'),
            ('Strom & Gas', 'zap'),
            ('Internet, TV & Rundfunk', 'wifi'),
            ('Möbel & Einrichtung', 'sofa')
        ],
        'Mobilität & Auto': [
            ('Tanken & Kraftstoff', 'fuel'),
            ('ÖPNV & Bahnfahrten', 'bus'),
            ('Kfz-Versicherung & Reparatur', 'wrench')
        ],
        'Restaurant & Freizeit': [
            ('Restaurant & Café', 'utensils'),
            ('Lieferdienst', 'bike'),
            ('Urlaub & Reisen', 'plane'),
            ('Kino, Konzerte & Hobbys', 'ticket')
        ],
        'Abos & Verträge': [
            ('Streaming (Netflix, Spotify etc.)', 'tv'),
            ('Mobilfunk & Telefon', 'smartphone'),
            ('Fitness & Sportvereine', 'dumbbell')
        ],
        'Shopping & Kleidung': [
            ('Kleidung & Schuhe', 'shirt'),
            ('Elektronik & Gadgets', 'laptop')
        ],
        'Gesundheit & Apotheke': [
            ('Apotheke & Medikamente', 'pill'),
            ('Arzt & Behandlungen', 'stethoscope')
        ],
        'Gehalt & Einnahmen': [
            ('Monatsgehalt', 'briefcase'),
            ('Bonus & Sonderzahlungen', 'gift'),
            ('Steuererstattung', 'receipt')
        ]
    }

    sub_entries = []
    for parent_name, subs in subcategories_map.items():
        if parent_name in parents:
            p = parents[parent_name]
            for sub_name, icon in subs:
                sub_entries.append((sub_name, p['type'], icon, p['color'], 0, p['id']))

    if sub_entries:
        conn.executemany("""
            INSERT INTO categories (name, type, icon, color, is_transfer, parent_id)
            VALUES (?, ?, ?, ?, ?, ?)
        """, sub_entries)

def seed_defaults(conn):
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) FROM accounts")
    if cur.fetchone()[0] > 0:
        return

    conn.execute("INSERT INTO accounts (name, account_type, initial_balance, color, icon) VALUES ('Girokonto', 'checking', 0.0, '#3b82f6', 'landmark')")
    conn.execute("INSERT INTO accounts (name, account_type, initial_balance, color, icon) VALUES ('Tagesgeld', 'savings', 0.0, '#10b981', 'piggy-bank')")
    conn.execute("INSERT INTO accounts (name, account_type, initial_balance, color, icon) VALUES ('PayPal', 'paypal', 0.0, '#0284c7', 'wallet')")

    categories = [
        ('Lebensmittel & Haushalt', 'expense', 'shopping-cart', '#10b981', 0),
        ('Wohnen & Miete', 'expense', 'home', '#6366f1', 0),
        ('Mobilität & Auto', 'expense', 'car', '#f59e0b', 0),
        ('Restaurant & Freizeit', 'expense', 'utensils', '#ec4899', 0),
        ('Abos & Verträge', 'expense', 'tv', '#8b5cf6', 0),
        ('Shopping & Kleidung', 'expense', 'shopping-bag', '#06b6d4', 0),
        ('Gesundheit & Apotheke', 'expense', 'heart-pulse', '#ef4444', 0),
        ('Gehalt & Einnahmen', 'income', 'trending-up', '#22c55e', 0),
        ('Sonstige Einnahmen', 'income', 'arrow-down-left', '#14b8a6', 0),
        ('Umbuchung', 'expense', 'arrow-left-right', '#64748b', 1),
        ('Sonstiges', 'expense', 'help-circle', '#94a3b8', 0)
    ]
    conn.executemany("INSERT INTO categories (name, type, icon, color, is_transfer, parent_id) VALUES (?, ?, ?, ?, ?, NULL)", categories)
    seed_default_subcategories_if_needed(conn)

    labels = [
        ('Gemeinsam', '#6366f1', 0),
        ('Haushalt', '#3b82f6', 0),
        ('Freizeit', '#ec4899', 0),
        ('Urlaub', '#f59e0b', 0),
        ('Haustier', '#10b981', 0)
    ]
    conn.executemany("INSERT INTO labels (name, color, is_person) VALUES (?, ?, ?)", labels)

    rules = [
        ('Rewe / Edeka / Lidl / Aldi', 'either', 'regex', r'(?i)(rewe|edeka|lidl|aldi|kaufland|penny|netto|alnatura)', 1, 0, '[1]'),
        ('Miete', 'either', 'contains', 'Miete', 2, 0, '[1]'),
        ('Tanken / Sprit', 'either', 'regex', r'(?i)(aral|shell|total|esso|jet\s|tanken)', 3, 0, '[]'),
        ('Deutsche Bahn / ÖPNV', 'either', 'regex', r'(?i)(db vertrieb|bahn\.de|bvg|hvv|kvb|vvs|mvv)', 3, 0, '[]'),
        ('Streaming / Abos', 'either', 'regex', r'(?i)(netflix|spotify|disney\+|amazon prime|apple\.com|youtube)', 5, 0, '[1]'),
        ('Gehalt', 'purpose', 'regex', r'(?i)(gehalt|lohn|bezüge|entgelt)', 8, 0, '[]'),
        ('Apotheke / Arzt', 'either', 'regex', r'(?i)(apotheke|arzt|labor|praxis)', 7, 0, '[]'),
        ('Eigener Übertrag / Umbuchung', 'either', 'regex', r'(?i)(umbuchung|übertrag eigenes konto)', 10, 1, '[]'),
    ]
    conn.executemany("INSERT INTO rules (name, match_field, match_type, match_pattern, category_id, is_transfer, labels_json) VALUES (?, ?, ?, ?, ?, ?, ?)", rules)

    profiles = [
        ('Sparkasse', ';', '%d.%m.%Y', ',', 'Buchungstag', 'Beguenstigter/Zahlungspflichtiger', 'Verwendungszweck', 'Betrag', '', ''),
        ('ING', ';', '%d.%m.%Y', ',', 'Buchung', 'Auftraggeber/Empfänger', 'Verwendungszweck', 'Betrag', '', ''),
        ('DKB', ';', '%d.%m.%Y', ',', 'Buchungsdatum', 'Zahlungsempfänger*in', 'Verwendungszweck', 'Betrag (€)', '', ''),
        ('PayPal', ',', '%d/%m/%Y', '.', 'Datum', 'Name', 'Hinweis', 'Netto', '', ''),
        ('Standard CSV (Semikolon)', ';', '%d.%m.%Y', ',', 'Datum', 'Empfaenger', 'Verwendungszweck', 'Betrag', '', ''),
        ('Standard CSV (Komma)', ',', '%Y-%m-%d', '.', 'date', 'payee', 'purpose', 'amount', '', '')
    ]
    conn.executemany("""
        INSERT INTO import_profiles (name, delimiter, date_format, decimal_sep, col_date, col_payee, col_purpose, col_amount, col_credit, col_debit)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, profiles)

def generate_tx_hash(account_id, date_str, amount, payee, purpose):
    """
    Generates a cryptographic hash for deduplication based strictly on core fields:
    account_id, date, amount, normalized payee, and normalized purpose.
    Whitespace and casing are normalized for maximum deduplication reliability.
    """
    norm_payee = re.sub(r'\s+', ' ', (payee or "").strip().lower())
    norm_purpose = re.sub(r'\s+', ' ', (purpose or "").strip().lower())
    norm_amount = f"{float(amount):.2f}"
    content = f"{account_id}|{date_str}|{norm_amount}|{norm_payee}|{norm_purpose}"
    return hashlib.sha256(content.encode('utf-8')).hexdigest()
