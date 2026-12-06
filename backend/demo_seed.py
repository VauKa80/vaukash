"""
Generates realistic demo transactions for demonstration and immediate testing.
"""

import random
from datetime import datetime, timedelta
from .database import generate_tx_hash
from .rule_engine import apply_rules_to_tx
from .logger import logger

def seed_realistic_demo_data(conn):
    logger.info("Demo-Daten Generierung gestartet...")
    cur = conn.cursor()

    # Get accounts
    cur.execute("SELECT id, name FROM accounts")
    accounts = cur.fetchall()
    if not accounts:
        logger.warning("Demo-Daten Generierung abgebrochen: Keine Konten in der Datenbank vorhanden.")
        return 0
    giro_id = accounts[0][0]
    paypal_id = accounts[2][0] if len(accounts) > 2 else giro_id

    # Get labels
    cur.execute("SELECT id, name FROM labels")
    labels = {r[1]: r[0] for r in cur.fetchall()}
    lbl_gemeinsam = labels.get('Gemeinsam') or labels.get('Haushalt')
    lbl_urlaub = labels.get('Urlaub')
    lbl_freizeit = labels.get('Freizeit')
    lbl_person_a = labels.get('Person A')

    # Get categories dynamically
    cur.execute("SELECT id, name FROM categories")
    cat_map = {r[1]: r[0] for r in cur.fetchall()}
    cat_gehalt = cat_map.get('Gehalt & Einnahmen') or cat_map.get('Gehalt') or cat_map.get('Sonstige Einnahmen')
    cat_wohnen = cat_map.get('Wohnen & Miete') or cat_map.get('Wohnen')
    cat_sonstiges = cat_map.get('Sonstiges')

    today = datetime.today()

    demo_templates = [
        # Payee, Purpose, min_amount, max_amount, is_income, fixed_labels, target_acc
        ("REWE Markt GmbH", "Kartenzahlung Filiale 1045", 25.50, 95.80, False, [lbl_gemeinsam] if lbl_gemeinsam else [], giro_id),
        ("LIDL Dienstleistung", "Lebensmitteleinkauf", 18.20, 64.30, False, [lbl_gemeinsam] if lbl_gemeinsam else [], giro_id),
        ("EDEKA Center", "Kartenzahlung", 32.00, 110.00, False, [lbl_gemeinsam] if lbl_gemeinsam else [], giro_id),
        ("Hausverwaltung Müller", "Miete Wohnung 3. OG", 890.00, 890.00, False, [lbl_gemeinsam] if lbl_gemeinsam else [], giro_id),
        ("Stadtwerke Energie", "Abschlag Strom & Gas", 125.00, 125.00, False, [lbl_gemeinsam] if lbl_gemeinsam else [], giro_id),
        ("ARAL Tankstelle", "Kraftstoff Super E10", 45.00, 85.00, False, [], giro_id),
        ("Deutsche Bahn", "Ticket ICE München-Berlin", 39.90, 89.90, False, [lbl_urlaub] if lbl_urlaub else [], giro_id),
        ("Netflix International B.V.", "Abonnement Standard", 13.99, 13.99, False, [lbl_freizeit] if lbl_freizeit else [], paypal_id),
        ("Spotify AB", "Family Abo", 17.99, 17.99, False, [lbl_freizeit] if lbl_freizeit else [], paypal_id),
        ("Ristorante Da Luigi", "Abendessen zu zweit", 48.00, 95.00, False, [lbl_freizeit] if lbl_freizeit else [], giro_id),
        ("Amazon Payments", "Haushaltsartikel Bestellung", 15.99, 79.99, False, [lbl_gemeinsam] if lbl_gemeinsam else [], paypal_id),
        ("Apotheke am Markt", "Medikamente & Vitamine", 12.50, 38.00, False, [], giro_id),
        ("Zalando SE", "Kleidung & Schuhe", 45.00, 120.00, False, [], paypal_id),
        ("Arbeitgeber AG", "Gehalt / Bezüge Monat", 2950.00, 3100.00, True, [], giro_id),
    ]

    count = 0
    with conn:
        # Generate transactions for the last 3 months
        for month_offset in range(3, -1, -1):
            base_date = today - timedelta(days=month_offset * 30)

            # Monthly Salary
            salary_date = (base_date.replace(day=1) + timedelta(days=27)).strftime('%Y-%m-%d')
            s_amount = round(random.uniform(2950.0, 3150.0), 2)
            cur.execute("""
                INSERT OR IGNORE INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, hash)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (giro_id, salary_date, s_amount, "TechCorp Solutions GmbH", "Gehalt / Lohnabrechnung", cat_gehalt, 0,
                  generate_tx_hash(giro_id, salary_date, s_amount, "TechCorp Solutions GmbH", "Gehalt")))
            count += 1

            # Monthly Rent
            rent_date = (base_date.replace(day=1) + timedelta(days=1)).strftime('%Y-%m-%d')
            cur.execute("""
                INSERT OR IGNORE INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, hash)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (giro_id, rent_date, -890.0, "Hausverwaltung Müller", "Miete Wohnung 3. OG", cat_wohnen, 0,
                  generate_tx_hash(giro_id, rent_date, -890.0, "Hausverwaltung Müller", "Miete")))
            tx_id = cur.lastrowid
            if tx_id and lbl_gemeinsam:
                cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id, lbl_gemeinsam))
            if tx_id and lbl_person_a:
                cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id, lbl_person_a))
            count += 1

            # Monthly Strom
            strom_date = (base_date.replace(day=1) + timedelta(days=3)).strftime('%Y-%m-%d')
            cur.execute("""
                INSERT OR IGNORE INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, hash)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (giro_id, strom_date, -125.0, "Stadtwerke Energie", "Abschlag Strom & Gas", cat_wohnen, 0,
                  generate_tx_hash(giro_id, strom_date, -125.0, "Stadtwerke Energie", "Strom")))
            tx_id = cur.lastrowid
            if tx_id and lbl_gemeinsam:
                cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id, lbl_gemeinsam))
            count += 1

            # Multiple grocery and variable expenses per month
            for _ in range(12):
                tmpl = random.choice(demo_templates[:12])
                payee, purpose, min_a, max_a, is_inc, fix_lbls, acc_id = tmpl
                amt = -round(random.uniform(min_a, max_a), 2)
                day_rand = min(28, max(1, random.randint(1, 28)))
                tx_date = (base_date.replace(day=1) + timedelta(days=day_rand)).strftime('%Y-%m-%d')

                # Auto rules
                rule_res = apply_rules_to_tx(conn, amt, tx_date, payee, purpose)
                cat_id = rule_res[0] if rule_res else None
                is_trans = rule_res[1] if rule_res else 0
                auto_lbls = rule_res[2] if rule_res and len(rule_res) > 2 else []
                tx_hash = generate_tx_hash(acc_id, tx_date, amt, payee, purpose + f" {random.randint(100,999)}")

                final_cat_id = cat_id if (cat_id and cat_id in cat_map.values()) else cat_sonstiges
                cur.execute("""
                    INSERT OR IGNORE INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, hash)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, (acc_id, tx_date, amt, payee, purpose, final_cat_id, is_trans, tx_hash))
                new_id = cur.lastrowid
                if new_id:
                    all_labels = set(filter(None, fix_lbls + auto_lbls))
                    for lid in all_labels:
                        cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (new_id, lid))
                    count += 1

    logger.info("Demo-Daten Generierung abgeschlossen: %d Transaktionen erstellt", count)
    return count
