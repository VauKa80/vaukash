"""
High-performance, Zero-Dependency REST API and Static File Server.
Runs standalone with standard Python 3 or inside Docker container.
"""

import os
import json
import base64
import urllib.parse
import traceback
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from datetime import datetime

from .database import get_db, init_db, DB_PATH, init_db_connection
from .auth import (
    init_users_db,
    authenticate_user,
    create_session,
    validate_session,
    destroy_session,
    get_user_db_connection,
    persist_user_db,
    list_users,
    find_user_by_id,
    create_user,
    update_user_role,
    update_user_status,
    delete_user,
    count_users,
    change_user_password,
    migrate_existing_database_to_first_admin
)
from .rule_engine import (
    retroactively_apply_rules,
    apply_rules_to_tx,
    apply_rules_to_selected_txs,
    ensure_recurring_rule_for_tx,
    retroactively_apply_recurring_rules,
    explain_rule_match,
    match_payee,
    extract_order_link,
    retroactively_apply_payees
)
from .importer import preview_csv, execute_import
from .stats import get_dashboard_stats, get_month_course_forecast, get_settlement_calculation, get_unterhalt_data, get_day_details, get_net_worth_trend, get_category_cashflow
from .fints_service import (
    discover_bank_info,
    start_sync_task,
    get_sync_status,
    submit_tan,
    cancel_sync
)
from .data_quality import (
    get_data_quality_stats,
    find_duplicate_transactions,
    resolve_duplicates,
    ignore_duplicate_pairs,
    get_category_suggestions_for_uncategorized,
    apply_category_assignments,
    clean_zero_amount_transactions
)
from .logger import logger, get_logs, clear_logs, get_raw_logs

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(BASE_DIR, "static")

class FinanceAPIHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

    def log_message(self, format, *args):
        try:
            msg = format % args
        except Exception:
            msg = " ".join(str(a) for a in args)

        # Do not spam logs with high-frequency log polling or health checks unless non-200
        if ("/api/logs" in msg or "/api/health" in msg or "/health" in msg) and '" 200 ' in msg:
            return

        status = None
        if len(args) >= 2:
            try:
                status = int(args[1])
            except (ValueError, TypeError):
                pass

        if status and status >= 500:
            logger.error("HTTP %s", msg)
        elif status and status >= 400 and status != 404:
            logger.warning("HTTP %s", msg)
        else:
            logger.info("HTTP %s", msg)

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, message, status=400):
        self.send_json({"error": message}, status=status)

    def parse_body(self):
        content_length = int(self.headers.get("Content-Length", 0))
        if content_length == 0:
            return {}
        body = self.rfile.read(content_length).decode("utf-8")
        try:
            return json.loads(body)
        except Exception:
            return {"raw": body}

    def get_session_token(self) -> str:
        cookie_header = self.headers.get("Cookie", "")
        if cookie_header:
            from http.cookies import SimpleCookie
            cookie = SimpleCookie()
            try:
                cookie.load(cookie_header)
                if "vaukash_session" in cookie:
                    return cookie["vaukash_session"].value
            except Exception:
                pass
        auth_hdr = self.headers.get("Authorization", "")
        if auth_hdr.startswith("Bearer "):
            return auth_hdr.split(" ", 1)[1].strip()
        return ""

    def get_current_user(self):
        token = self.get_session_token()
        if not token:
            return None
        return validate_session(token)

    def check_auth(self):
        # Healthcheck bypass
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path in ("/api/health", "/health", "/api/auth/login", "/api/auth/logout"):
            return True

        user = self.get_current_user()
        if not user:
            self.send_error_json("Authentifizierung erforderlich", 401)
            return False
        return True

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    # =========================================================================
    # GET Requests
    # =========================================================================
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        # Static assets and healthcheck bypass authentication
        if not path.startswith("/api/"):
            if path == "/" or not os.path.exists(os.path.join(STATIC_DIR, path.lstrip("/"))):
                self.path = "/index.html"
            return super().do_GET()

        # Healthcheck endpoint
        if path in ("/api/health", "/health"):
            return self.send_json({"status": "ok", "database": "connected"})

        if not self.check_auth():
            return

        user = self.get_current_user()
        if not user:
            return self.send_error_json("Authentifizierung erforderlich", 401)

        # Auth current user info
        if path == "/api/auth/me":
            return self.send_json({
                "id": user["id"],
                "username": user["username"],
                "role": user["role"]
            })

        # Admin user list
        if path == "/api/admin/users":
            if user["role"] != "admin":
                return self.send_error_json("Zugriff verweigert: Nur für Administratoren", 403)
            return self.send_json(list_users())

        try:
            conn = get_user_db_connection(user["id"], user["key"])
        except Exception as e:
            logger.error("Fehler beim Öffnen der Benutzerdatenbank: %s", e)
            return self.send_error_json(f"Datenbankfehler: {e}", 500)

        try:
            # Accounts
            if path == "/api/accounts":
                cur = conn.cursor()
                cur.execute("""
                    SELECT a.*, COALESCE(SUM(t.amount), 0.0) as tx_sum
                    FROM accounts a
                    LEFT JOIN transactions t ON a.id = t.account_id
                    GROUP BY a.id
                    ORDER BY a.name ASC
                """)
                accounts = []
                for r in cur.fetchall():
                    mapping = {}
                    if r["import_mapping_json"]:
                        try:
                            mapping = json.loads(r["import_mapping_json"])
                        except Exception:
                            mapping = {}
                    accounts.append({
                        "id": r["id"],
                        "name": r["name"],
                        "account_type": r["account_type"],
                        "initial_balance": r["initial_balance"],
                        "current_balance": round(r["initial_balance"] + r["tx_sum"], 2),
                        "currency": r["currency"],
                        "color": r["color"],
                        "icon": r["icon"],
                        "include_in_net_worth": bool(r["include_in_net_worth"]),
                        "import_mapping": mapping,
                        "fints_blz": r["fints_blz"] or "",
                        "fints_server": r["fints_server"] or "",
                        "fints_user_id": r["fints_user_id"] or "",
                        "fints_iban": r["fints_iban"] or "",
                        "fints_secfunc": r["fints_secfunc"] or "",
                        "fints_tan_medium": r["fints_tan_medium"] or "",
                        "fints_last_sync": r["fints_last_sync"] or None
                    })
                return self.send_json(accounts)

            # Calculate initial balance for account: /api/accounts/<id>/calculate-initial-balance
            if path.startswith("/api/accounts/") and path.endswith("/calculate-initial-balance"):
                parts = path.split("/")
                try:
                    acc_id = int(parts[3])
                except (IndexError, ValueError):
                    return self.send_error_json("Ungültige Konto-ID", 400)

                target_balance_str = query.get("target_balance", [None])[0]
                target_date = query.get("target_date", [None])[0]
                mode = query.get("mode", ["current"])[0]

                if target_balance_str is None or target_balance_str == "":
                    return self.send_error_json("target_balance erforderlich", 400)

                try:
                    target_balance = float(str(target_balance_str).replace(",", "."))
                except ValueError:
                    return self.send_error_json("target_balance muss eine Zahl sein", 400)

                cur = conn.cursor()
                cur.execute("SELECT id, name, initial_balance FROM accounts WHERE id = ?", (acc_id,))
                acc = cur.fetchone()
                if not acc:
                    return self.send_error_json("Konto nicht gefunden", 404)

                # Total transactions for this account across all dates
                cur.execute("SELECT COALESCE(SUM(amount), 0.0), COUNT(*) FROM transactions WHERE account_id = ?", (acc_id,))
                all_row = cur.fetchone()
                total_tx_sum = float(all_row[0])
                total_tx_count = int(all_row[1])

                if mode == "date" and target_date:
                    cur.execute("""
                        SELECT COALESCE(SUM(amount), 0.0), COUNT(*)
                        FROM transactions
                        WHERE account_id = ? AND date <= ?
                    """, (acc_id, target_date))
                    row = cur.fetchone()
                    tx_sum = float(row[0])
                    tx_count = int(row[1])
                else:
                    mode = "current"
                    tx_sum = total_tx_sum
                    tx_count = total_tx_count

                calc_initial_balance = round(target_balance - tx_sum, 2)
                resulting_current_balance = round(calc_initial_balance + total_tx_sum, 2)

                return self.send_json({
                    "account_id": acc_id,
                    "mode": mode,
                    "target_balance": target_balance,
                    "target_date": target_date or "",
                    "tx_sum": round(tx_sum, 2),
                    "tx_count": tx_count,
                    "total_tx_sum": round(total_tx_sum, 2),
                    "total_tx_count": total_tx_count,
                    "future_tx_count": total_tx_count - tx_count,
                    "future_tx_sum": round(total_tx_sum - tx_sum, 2),
                    "calculated_initial_balance": calc_initial_balance,
                    "resulting_current_balance": resulting_current_balance
                })

            # Categories
            if path == "/api/categories":
                cur = conn.cursor()
                cur.execute("""
                    SELECT c.*, p.name as parent_name, p.color as parent_color, p.icon as parent_icon,
                           (SELECT COUNT(*) FROM categories WHERE parent_id = c.id) as subcategory_count,
                           (SELECT COUNT(*) FROM transactions WHERE category_id = c.id) as transaction_count
                    FROM categories c
                    LEFT JOIN categories p ON c.parent_id = p.id
                    ORDER BY 
                        c.type DESC,
                        CASE WHEN c.parent_id IS NULL THEN c.id ELSE c.parent_id END ASC,
                        CASE WHEN c.parent_id IS NULL THEN 0 ELSE 1 END ASC,
                        c.name ASC
                """)
                cats = [dict(r) for r in cur.fetchall()]
                return self.send_json(cats)

            # Labels
            if path == "/api/labels":
                cur = conn.cursor()
                cur.execute("SELECT * FROM labels ORDER BY name ASC")
                labels = [dict(r) for r in cur.fetchall()]
                return self.send_json(labels)

            # Rules
            if path == "/api/rules":
                cur = conn.cursor()
                cur.execute("""
                    SELECT r.*, c.name as category_name, c.color as category_color,
                           ta.name as transfer_account_name, ta.color as transfer_account_color
                    FROM rules r
                    LEFT JOIN categories c ON r.category_id = c.id
                    LEFT JOIN accounts ta ON r.transfer_account_id = ta.id
                    ORDER BY r.priority DESC, r.id ASC
                """)
                rules = []
                for r in cur.fetchall():
                    d = dict(r)
                    try:
                        d["labels"] = json.loads(r["labels_json"] or "[]")
                    except Exception:
                        d["labels"] = []
                    rules.append(d)
                return self.send_json(rules)

            # Recurring Rules
            if path == "/api/recurring-rules":
                cur = conn.cursor()
                cur.execute("""
                    SELECT rr.*, c.name as category_name, c.color as category_color
                    FROM recurring_rules rr
                    LEFT JOIN categories c ON rr.category_id = c.id
                    ORDER BY rr.id ASC
                """)
                rec_rules = [dict(r) for r in cur.fetchall()]
                return self.send_json(rec_rules)

            # Payees
            if path == "/api/payees":
                cur = conn.cursor()
                cur.execute("""
                    SELECT p.*, c.name as default_category_name, c.color as default_category_color,
                           c.name as category_name, c.color as category_color
                    FROM payees p
                    LEFT JOIN categories c ON p.default_category_id = c.id
                    ORDER BY p.name ASC
                """)
                return self.send_json([dict(r) for r in cur.fetchall()])

            # Import Profiles
            if path == "/api/import/profiles":
                cur = conn.cursor()
                cur.execute("SELECT * FROM import_profiles ORDER BY name ASC")
                return self.send_json([dict(r) for r in cur.fetchall()])

            # Saved Filters
            if path == "/api/filters":
                cur = conn.cursor()
                cur.execute("SELECT * FROM saved_filters ORDER BY name ASC")
                saved_filters = []
                for r in cur.fetchall():
                    d = dict(r)
                    try:
                        d["category_ids"] = json.loads(r["category_ids_json"] or "[]")
                    except Exception:
                        d["category_ids"] = []
                    try:
                        d["label_ids"] = json.loads(r["label_ids_json"] or "[]")
                    except Exception:
                        d["label_ids"] = []
                    saved_filters.append(d)
                return self.send_json(saved_filters)

            # Report Presets
            if path == "/api/report-presets":
                cur = conn.cursor()
                cur.execute("SELECT * FROM report_presets ORDER BY name ASC")
                report_presets = []
                for r in cur.fetchall():
                    d = dict(r)
                    try:
                        d["category_ids"] = json.loads(r["category_ids_json"] or "[]")
                    except Exception:
                        d["category_ids"] = []
                    try:
                        d["label_ids"] = json.loads(r["label_ids_json"] or "[]")
                    except Exception:
                        d["label_ids"] = []
                    report_presets.append(d)
                return self.send_json(report_presets)

            # Budgets API
            if path == "/api/budgets":
                cur = conn.cursor()
                cur.execute("SELECT * FROM budgets")
                bud_list = [dict(r) for r in cur.fetchall()]
                return self.send_json(bud_list)

            # Budget Suggestion API (calculated from historical transactions)
            if path == "/api/budgets/suggest":
                raw_cat_id = query.get("category_id", [None])[0]
                if not raw_cat_id:
                    return self.send_error_json("Parameter 'category_id' erforderlich", 400)
                try:
                    category_id = int(raw_cat_id)
                except ValueError:
                    return self.send_error_json("Ungültige category_id", 400)
                ref_date = query.get("ref_date", [None])[0]
                from .forecast_budget import calculate_budget_suggestion
                sugg = calculate_budget_suggestion(conn, category_id, ref_date)
                if sugg is None:
                    return self.send_error_json("Kategorie nicht gefunden", 404)
                return self.send_json(sugg)

            # Amortization Plans API (Tilgungspläne)
            if path == "/api/amortization-plans":
                from .amortization import get_all_plans
                plans = get_all_plans(conn)
                return self.send_json(plans)

            if path.startswith("/api/amortization-plans/"):
                parts = path.strip("/").split("/")
                if len(parts) == 3 and parts[2].isdigit():
                    plan_id = int(parts[2])
                    from .amortization import get_plan_details
                    p = get_plan_details(conn, plan_id)
                    if not p:
                        return self.send_error_json("Tilgungsplan nicht gefunden", 404)
                    return self.send_json(p)
                elif len(parts) == 6 and parts[2].isdigit() and parts[3] == "installments" and parts[4].isdigit() and parts[5] == "transaction-suggestions":
                    plan_id = int(parts[2])
                    inst_id = int(parts[4])
                    from .amortization import get_transaction_suggestions_for_installment
                    suggs = get_transaction_suggestions_for_installment(conn, plan_id, inst_id)
                    if suggs is None:
                        return self.send_error_json("Tilgungsplan oder Rate nicht gefunden", 404)
                    return self.send_json(suggs)

            # Forecast API
            if path == "/api/stats/forecast":
                account_id = query.get("account_id", [None])[0]
                from .forecast_budget import get_forecast_stats
                fc = get_forecast_stats(conn, account_id)
                return self.send_json(fc)

            # Budget Report API
            if path == "/api/stats/budgets":
                start_date = query.get("start_date", [None])[0]
                end_date = query.get("end_date", [None])[0]
                from .forecast_budget import get_budget_report
                br = get_budget_report(conn, start_date, end_date)
                return self.send_json(br)

            # Reports / Unterhalt API
            if path in ("/api/unterhalt", "/api/reports"):
                start_date = query.get("start_date", [None])[0]
                end_date = query.get("end_date", [None])[0]
                raw_lbl_ids = query.get("label_ids", []) + query.get("label_id", [])
                lbl_tokens = []
                for item in raw_lbl_ids:
                    if item:
                        lbl_tokens.extend([x.strip() for x in str(item).split(",") if x.strip()])
                lbl_ids = [int(x) for x in set(lbl_tokens) if x.isdigit()]

                raw_cat_ids = query.get("category_ids", []) + query.get("category_id", [])
                cat_tokens = []
                for item in raw_cat_ids:
                    if item:
                        cat_tokens.extend([x.strip() for x in str(item).split(",") if x.strip()])
                cat_ids = [int(x) for x in set(cat_tokens) if x.isdigit()]

                u_data = get_unterhalt_data(conn, start_date=start_date, end_date=end_date, label_ids=lbl_ids, category_ids=cat_ids)
                return self.send_json(u_data)

            # Amortization suggestions for a transaction
            if path.startswith("/api/transactions/"):
                parts = path.strip("/").split("/")
                if len(parts) == 4 and parts[2].isdigit() and parts[3] == "amortization-suggestions":
                    tx_id = int(parts[2])
                    from .amortization import get_amortization_suggestions_for_transaction
                    suggestions = get_amortization_suggestions_for_transaction(conn, tx_id)
                    if suggestions is None:
                        return self.send_error_json("Buchung nicht gefunden", 404)
                    return self.send_json(suggestions)

            # Single Transaction by ID
            if path.startswith("/api/transactions/"):
                parts = path.strip("/").split("/")
                if len(parts) == 3 and parts[2].isdigit():
                    tx_id = int(parts[2])
                    cur = conn.cursor()
                    cur.execute("""
                        SELECT t.*, a.name as account_name, a.color as account_color,
                               c.name as category_name, c.color as category_color, c.icon as category_icon,
                               p.name as parent_name,
                               ta.name as transfer_account_name, ta.color as transfer_account_color,
                               ai.id as amortization_installment_id, ai.installment_number as amortization_installment_number,
                               ap.id as amortization_plan_id, ap.name as amortization_plan_name,
                               py.name as payee_name, py.order_url_template, py.order_id_regex,
                               so.amount as split_original_amount, so.date as split_original_date,
                               so.payee as split_original_payee, so.purpose as split_original_purpose,
                               (SELECT COUNT(*) FROM transactions sub WHERE sub.split_parent_id = so.id) as split_siblings_count
                        FROM transactions t
                        JOIN accounts a ON t.account_id = a.id
                        LEFT JOIN categories c ON t.category_id = c.id
                        LEFT JOIN categories p ON c.parent_id = p.id
                        LEFT JOIN accounts ta ON t.transfer_account_id = ta.id
                        LEFT JOIN amortization_installments ai ON t.id = ai.transaction_id
                        LEFT JOIN amortization_plans ap ON ai.plan_id = ap.id
                        LEFT JOIN payees py ON t.payee_id = py.id
                        LEFT JOIN split_originals so ON t.split_parent_id = so.id
                        WHERE t.id = ?
                    """, (tx_id,))
                    row = cur.fetchone()
                    if not row:
                        return self.send_error_json("Buchung nicht gefunden", 404)
                    tx_dict = dict(row)
                    if tx_dict.get("order_url_template") and tx_dict.get("order_id_regex"):
                        oid, ourl = extract_order_link(tx_dict["order_url_template"], tx_dict["order_id_regex"], tx_dict["payee"], tx_dict["purpose"])
                        tx_dict["order_id"] = oid
                        tx_dict["order_url"] = ourl
                    else:
                        tx_dict["order_id"] = None
                        tx_dict["order_url"] = None
                    cur.execute("""
                        SELECT l.id, l.name, l.color, l.is_person
                        FROM transaction_labels tl
                        JOIN labels l ON tl.label_id = l.id
                        WHERE tl.transaction_id = ?
                    """, (tx_id,))
                    tx_dict["labels"] = [
                        {
                            "id": lr["id"],
                            "name": lr["name"],
                            "color": lr["color"],
                            "is_person": bool(lr["is_person"])
                        }
                        for lr in cur.fetchall()
                    ]
                    return self.send_json(tx_dict)

            # Transactions with filters & pagination
            if path == "/api/transactions":
                account_id = query.get("account_id", [None])[0]
                
                raw_cat_ids = query.get("category_ids", []) + query.get("category_id", [])
                cat_tokens = []
                for item in raw_cat_ids:
                    if item:
                        cat_tokens.extend([x.strip() for x in str(item).split(",") if x.strip()])
                cat_tokens = list(set(cat_tokens))

                raw_lbl_ids = query.get("label_ids", []) + query.get("label_id", [])
                lbl_tokens = []
                for item in raw_lbl_ids:
                    if item:
                        lbl_tokens.extend([x.strip() for x in str(item).split(",") if x.strip()])
                lbl_tokens = list(set(lbl_tokens))

                raw_ids = query.get("ids", []) + query.get("id", [])
                id_tokens = []
                for item in raw_ids:
                    if item:
                        id_tokens.extend([x.strip() for x in str(item).split(",") if x.strip().isdigit()])
                id_tokens = list(set(id_tokens))

                search = query.get("search", [None])[0]
                raw_amount = query.get("amount", [None])[0]
                amount_mode = query.get("amount_mode", ["exact"])[0]
                start_date = query.get("start_date", [None])[0]
                end_date = query.get("end_date", [None])[0]
                sort_by = query.get("sort_by", [None])[0]
                sort_dir = query.get("sort_dir", ["desc"])[0]
                page = int(query.get("page", [1])[0])
                limit = int(query.get("limit", [50])[0])
                offset = (page - 1) * limit

                conditions = ["1=1"]
                params = []

                if account_id:
                    conditions.append("t.account_id = ?")
                    params.append(account_id)

                cat_exact_param = query.get("category_id_exact", [None])[0]
                if cat_exact_param:
                    if cat_exact_param == "none":
                        conditions.append("t.category_id IS NULL")
                    elif cat_exact_param.isdigit():
                        conditions.append("t.category_id = ?")
                        params.append(int(cat_exact_param))
                elif cat_tokens:
                    has_none = "none" in cat_tokens
                    num_cat_ids = [int(x) for x in cat_tokens if x.isdigit()]
                    if has_none and num_cat_ids:
                        placeholders = ",".join("?" * len(num_cat_ids))
                        conditions.append(f"(t.category_id IS NULL OR t.category_id IN ({placeholders}) OR t.category_id IN (SELECT id FROM categories WHERE parent_id IN ({placeholders})))")
                        params.extend(num_cat_ids + num_cat_ids)
                    elif has_none:
                        conditions.append("t.category_id IS NULL")
                    elif num_cat_ids:
                        placeholders = ",".join("?" * len(num_cat_ids))
                        conditions.append(f"(t.category_id IN ({placeholders}) OR t.category_id IN (SELECT id FROM categories WHERE parent_id IN ({placeholders})))")
                        params.extend(num_cat_ids + num_cat_ids)

                if lbl_tokens:
                    num_lbl_ids = [int(x) for x in lbl_tokens if x.isdigit()]
                    if num_lbl_ids:
                        placeholders = ",".join("?" * len(num_lbl_ids))
                        conditions.append(f"t.id IN (SELECT transaction_id FROM transaction_labels WHERE label_id IN ({placeholders}))")
                        params.extend(num_lbl_ids)

                if id_tokens:
                    num_ids = [int(x) for x in id_tokens]
                    placeholders = ",".join("?" * len(num_ids))
                    conditions.append(f"t.id IN ({placeholders})")
                    params.extend(num_ids)

                if search:
                    conditions.append("(t.payee LIKE ? OR t.purpose LIKE ? OR t.notes LIKE ?)")
                    term = f"%{search}%"
                    params.extend([term, term, term])

                if raw_amount not in (None, ""):
                    try:
                        target_amt = float(str(raw_amount).replace(",", "."))
                        tolerance_pct = float(amount_mode) if str(amount_mode) in ("5", "10", "15") else 0.0

                        if tolerance_pct > 0:
                            factor = tolerance_pct / 100.0
                            if target_amt < 0:
                                min_val = round(target_amt * (1.0 + factor), 2)
                                max_val = round(target_amt * (1.0 - factor), 2)
                                conditions.append("t.amount BETWEEN ? AND ?")
                                params.extend([min_val, max_val])
                            else:
                                abs_val = abs(target_amt)
                                min_val = round(abs_val * (1.0 - factor), 2)
                                max_val = round(abs_val * (1.0 + factor), 2)
                                conditions.append("ABS(t.amount) BETWEEN ? AND ?")
                                params.extend([min_val, max_val])
                        else:
                            if target_amt < 0:
                                conditions.append("ROUND(t.amount, 2) = ROUND(?, 2)")
                                params.append(target_amt)
                            else:
                                conditions.append("ROUND(ABS(t.amount), 2) = ROUND(?, 2)")
                                params.append(abs(target_amt))
                    except (ValueError, TypeError):
                        pass
                if start_date:
                    conditions.append("t.date >= ?")
                    params.append(start_date)
                if end_date:
                    conditions.append("t.date <= ?")
                    params.append(end_date)
                exclude_linked_amort = query.get("exclude_linked_amortization", ["0"])[0] in ("1", "true", "yes")
                if exclude_linked_amort:
                    allow_tx_id = query.get("allow_transaction_id", [None])[0]
                    if allow_tx_id and allow_tx_id.isdigit():
                        conditions.append("t.id NOT IN (SELECT transaction_id FROM amortization_installments WHERE transaction_id IS NOT NULL AND transaction_id != ?)")
                        params.append(int(allow_tx_id))
                    else:
                        conditions.append("t.id NOT IN (SELECT transaction_id FROM amortization_installments WHERE transaction_id IS NOT NULL)")

                is_transfer_param = query.get("is_transfer", [None])[0]
                if is_transfer_param in ("0", "1"):
                    conditions.append("t.is_transfer = ?")
                    params.append(int(is_transfer_param))

                category_type_param = query.get("category_type", [None])[0]
                if category_type_param == "expense":
                    conditions.append("(c.type = 'expense' OR (c.type IS NULL AND t.amount < 0))")
                elif category_type_param == "income":
                    conditions.append("(c.type = 'income' OR (c.type IS NULL AND t.amount > 0))")

                include_net_worth_only = query.get("include_in_net_worth", [None])[0] in ("1", "true", "yes")
                if include_net_worth_only and not account_id:
                    conditions.append("a.include_in_net_worth = 1")

                where_sql = " AND ".join(conditions)

                dir_sql = "ASC" if str(sort_dir).lower() == "asc" else "DESC"
                sort_sql_map = {
                    "date": f"t.date {dir_sql}, t.id {dir_sql}",
                    "account": f"a.name {dir_sql}, t.date DESC, t.id DESC",
                    "payee": f"COALESCE(NULLIF(t.payee, ''), t.purpose) {dir_sql}, t.date DESC, t.id DESC",
                    "category": f"COALESCE(c.name, '') {dir_sql}, t.date DESC, t.id DESC",
                    "labels": f"(SELECT GROUP_CONCAT(l.name, ', ') FROM transaction_labels tl JOIN labels l ON tl.label_id = l.id WHERE tl.transaction_id = t.id) {dir_sql}, t.date DESC, t.id DESC",
                    "amount": f"t.amount {dir_sql}, t.date DESC, t.id DESC"
                }
                order_by_sql = sort_sql_map.get(sort_by, "t.date DESC, t.id DESC")

                cur = conn.cursor()
                cur.execute(f"""
                    SELECT COUNT(*), COALESCE(SUM(t.amount), 0.0)
                    FROM transactions t
                    JOIN accounts a ON t.account_id = a.id
                    LEFT JOIN categories c ON t.category_id = c.id
                    WHERE {where_sql}
                """, params)
                count_sum = cur.fetchone()
                total = count_sum[0]
                filtered_sum = round(count_sum[1], 2)

                sql = f"""
                    SELECT t.*, a.name as account_name, a.color as account_color,
                           c.name as category_name, c.color as category_color, c.icon as category_icon,
                           p.name as parent_name,
                           ta.name as transfer_account_name, ta.color as transfer_account_color,
                           ai.id as amortization_installment_id, ai.installment_number as amortization_installment_number,
                           ap.id as amortization_plan_id, ap.name as amortization_plan_name,
                           py.name as payee_name, py.order_url_template, py.order_id_regex,
                           so.amount as split_original_amount, so.date as split_original_date,
                           so.payee as split_original_payee, so.purpose as split_original_purpose,
                           (SELECT COUNT(*) FROM transactions sub WHERE sub.split_parent_id = so.id) as split_siblings_count
                    FROM transactions t
                    JOIN accounts a ON t.account_id = a.id
                    LEFT JOIN categories c ON t.category_id = c.id
                    LEFT JOIN categories p ON c.parent_id = p.id
                    LEFT JOIN accounts ta ON t.transfer_account_id = ta.id
                    LEFT JOIN amortization_installments ai ON t.id = ai.transaction_id
                    LEFT JOIN amortization_plans ap ON ai.plan_id = ap.id
                    LEFT JOIN payees py ON t.payee_id = py.id
                    LEFT JOIN split_originals so ON t.split_parent_id = so.id
                    WHERE {where_sql}
                    ORDER BY {order_by_sql}
                    LIMIT ? OFFSET ?
                """
                cur.execute(sql, params + [limit, offset])
                tx_rows = cur.fetchall()

                tx_ids = [r["id"] for r in tx_rows]
                labels_by_tx = {}
                if tx_ids:
                    placeholders = ",".join("?" * len(tx_ids))
                    cur.execute(f"""
                        SELECT tl.transaction_id, l.id, l.name, l.color, l.is_person
                        FROM transaction_labels tl
                        JOIN labels l ON tl.label_id = l.id
                        WHERE tl.transaction_id IN ({placeholders})
                    """, tx_ids)
                    for row in cur.fetchall():
                        tid = row[0]
                        if tid not in labels_by_tx:
                            labels_by_tx[tid] = []
                        labels_by_tx[tid].append({
                            "id": row[1],
                            "name": row[2],
                            "color": row[3],
                            "is_person": bool(row[4])
                        })

                transactions = []
                for r in tx_rows:
                    d = dict(r)
                    d["labels"] = labels_by_tx.get(r["id"], [])
                    if d.get("order_url_template") and d.get("order_id_regex"):
                        oid, ourl = extract_order_link(d["order_url_template"], d["order_id_regex"], d["payee"], d["purpose"])
                        d["order_id"] = oid
                        d["order_url"] = ourl
                    else:
                        d["order_id"] = None
                        d["order_url"] = None
                    transactions.append(d)

                return self.send_json({
                    "transactions": transactions,
                    "total": total,
                    "filtered_sum": filtered_sum,
                    "page": page,
                    "pages": (total + limit - 1) // limit if limit > 0 else 1
                })

            # Dashboard Stats
            if path == "/api/stats/dashboard":
                account_id = query.get("account_id", [None])[0]
                start_date = query.get("start_date", [None])[0]
                end_date = query.get("end_date", [None])[0]
                avg_months = query.get("avg_months", [6])[0]
                stats = get_dashboard_stats(conn, account_id, start_date, end_date, avg_months=avg_months)
                return self.send_json(stats)

            # Month Course & Forecast Stats
            if path == "/api/stats/month-course":
                account_id = query.get("account_id", [None])[0]
                start_date = query.get("start_date", [None])[0]
                end_date = query.get("end_date", [None])[0]
                avg_months = query.get("avg_months", [6])[0]
                data = get_month_course_forecast(conn, account_id, start_date, end_date, avg_months=avg_months)
                return self.send_json(data)

            # Day Details
            if path == "/api/stats/day-details":
                date_param = query.get("date", [None])[0]
                account_param = query.get("account_id", [None])[0]
                if account_param and account_param.isdigit():
                    account_param = int(account_param)
                else:
                    account_param = None
                if not date_param:
                    return self.send_error_json("Datum erforderlich", 400)
                details = get_day_details(conn, date_param, account_param)
                return self.send_json(details)

            # Settlement Calculation
            if path == "/api/stats/settlement":
                start_date = query.get("start_date", [None])[0]
                end_date = query.get("end_date", [None])[0]
                settlement = get_settlement_calculation(conn, start_date, end_date)
                return self.send_json(settlement)

            # Net Worth Trend Stats
            if path == "/api/stats/net-worth-trend":
                account_id = query.get("account_id", [None])[0]
                start_date = query.get("start_date", [None])[0]
                end_date = query.get("end_date", [None])[0]
                trend = get_net_worth_trend(conn, account_id=account_id, start_date=start_date, end_date=end_date)
                return self.send_json(trend)

            # Category Cashflow Stats
            if path == "/api/stats/category-cashflow":
                months = query.get("months", [6])[0]
                end_date = query.get("end_date", [None])[0]
                account_id = query.get("account_id", [None])[0]
                category_type = query.get("category_type", ["expense"])[0]
                cashflow = get_category_cashflow(conn, months=months, end_date=end_date, account_id=account_id, category_type=category_type)
                return self.send_json(cashflow)

            # FinTS Sync Status
            if path == "/api/fints/sync/status":
                task_id = query.get("task_id", [None])[0]
                if not task_id:
                    return self.send_error_json("task_id erforderlich", 400)
                return self.send_json(get_sync_status(task_id))

            # Backup Download (User-specific serialized SQLite DB)
            if path == "/api/backup":
                try:
                    data = conn.serialize()
                    logger.info("Benutzer-Datenbank-Backup heruntergeladen (%d Bytes) von User %s", len(data), user['username'])
                    self.send_response(200)
                    self.send_header("Content-Type", "application/x-sqlite3")
                    self.send_header("Content-Disposition", f'attachment; filename="vaukash_{user["username"]}_backup_{datetime.now().strftime("%Y%m%d_%H%M%S")}.db"')
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                except Exception as be:
                    logger.error("Fehler beim Erstellen des Backups: %s", be)
                    return self.send_error_json("Fehler beim Erstellen des Backups", 500)

            # System Logs API
            if path == "/api/logs":
                limit = int(query.get("limit", [200])[0])
                level = query.get("level", [None])[0]
                search = query.get("search", [None])[0]
                since_id = query.get("since_id", [None])[0]
                res = get_logs(limit=limit, level=level, search=search, since_id=since_id)
                return self.send_json(res)

            # System Logs Raw Download
            if path == "/api/logs/download":
                level = query.get("level", [None])[0]
                search = query.get("search", [None])[0]
                text_content = get_raw_logs(level=level, search=search).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Disposition", f'attachment; filename="vaukash_logs_{datetime.now().strftime("%Y%m%d_%H%M%S")}.log"')
                self.send_header("Content-Length", str(len(text_content)))
                self.end_headers()
                self.wfile.write(text_content)
                return

            # Data Quality Stats
            if path == "/api/data-quality/stats":
                stats = get_data_quality_stats(conn)
                return self.send_json(stats)

            # Data Quality Duplicates
            if path == "/api/data-quality/duplicates":
                account_id = query.get("account_id", [None])[0]
                if account_id and account_id.isdigit():
                    account_id = int(account_id)
                else:
                    account_id = None
                mode = query.get("mode", ["fuzzy"])[0]
                max_groups = int(query.get("max_groups", [200])[0])
                res = find_duplicate_transactions(conn, account_id=account_id, mode=mode, max_groups=max_groups)
                return self.send_json(res)

            # Data Quality Category Suggestions for Uncategorized
            if path == "/api/data-quality/uncategorized":
                account_id = query.get("account_id", [None])[0]
                if account_id and account_id.isdigit():
                    account_id = int(account_id)
                else:
                    account_id = None
                search = query.get("search", [None])[0]
                limit = int(query.get("limit", [100])[0])
                offset = int(query.get("offset", [0])[0])
                min_confidence = int(query.get("min_confidence", [0])[0])
                res = get_category_suggestions_for_uncategorized(
                    conn,
                    account_id=account_id,
                    search=search,
                    limit=limit,
                    offset=offset,
                    min_confidence=min_confidence
                )
                return self.send_json(res)

            # Data Quality Orphan Transfers (Audit)
            if path in ("/api/data-quality/audit/orphans", "/api/data-quality/orphans"):
                cur = conn.cursor()
                cur.execute("SELECT id FROM transactions WHERE is_transfer = 1 AND transfer_tx_id IS NULL ORDER BY date DESC, id DESC")
                ids = [r[0] for r in cur.fetchall()]
                return self.send_json({"ids": ids, "count": len(ids)})

            self.send_error_json("Endpunkt nicht gefunden", 404)
        except Exception as e:
            traceback.print_exc()
            return self.send_error_json(f"Interner Serverfehler: {str(e)}", 500)

    # =========================================================================
    # POST Requests
    # =========================================================================
    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self.parse_body()

        # Auth Login (public)
        if path == "/api/auth/login":
            username = (body.get("username") or "").strip()
            password = body.get("password") or ""
            user_row, key, err = authenticate_user(username, password)
            if not user_row or not key:
                return self.send_error_json(err or "Ungültiger Benutzername oder Passwort", 401)
            token = create_session(user_row, key)
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Set-Cookie", f"vaukash_session={token}; Path=/; HttpOnly; SameSite=Lax")
            self.end_headers()
            return self.wfile.write(json.dumps({
                "token": token,
                "user": {
                    "id": user_row["id"],
                    "username": user_row["username"],
                    "role": user_row["role"]
                }
            }).encode("utf-8"))

        # Auth Logout (public or auth)
        if path == "/api/auth/logout":
            token = self.get_session_token()
            if token:
                destroy_session(token)
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Set-Cookie", "vaukash_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax")
            self.end_headers()
            return self.wfile.write(json.dumps({"message": "Erfolgreich abgemeldet"}).encode("utf-8"))

        if not self.check_auth():
            return

        user = self.get_current_user()
        if not user:
            return self.send_error_json("Authentifizierung erforderlich", 401)

        # Change Password
        if path == "/api/auth/change-password":
            old_password = body.get("old_password") or ""
            new_password = body.get("new_password") or ""
            if not old_password or not new_password:
                return self.send_error_json("Altes und neues Passwort erforderlich", 400)
            ok, msg, _ = change_user_password(user["id"], old_password, new_password)
            if not ok:
                return self.send_error_json(msg, 400)
            return self.send_json({"message": msg})

        # Admin User Creation
        if path == "/api/admin/users":
            if user["role"] != "admin":
                return self.send_error_json("Zugriff verweigert: Nur für Administratoren", 403)
            new_username = (body.get("username") or "").strip()
            new_password = body.get("password") or ""
            new_role = body.get("role") or "user"
            if not new_username or not new_password:
                return self.send_error_json("Benutzername und Passwort erforderlich")
            ok, res_or_err = create_user(new_username, new_password, new_role)
            if not ok:
                return self.send_error_json(res_or_err, 400)
            created_user = find_user_by_id(res_or_err)
            return self.send_json({
                "message": "Benutzer erfolgreich erstellt",
                "user": {
                    "id": created_user["id"],
                    "username": created_user["username"],
                    "role": created_user["role"]
                }
            })

        try:
            conn = get_user_db_connection(user["id"], user["key"])
        except Exception as e:
            logger.error("Fehler beim Öffnen der Benutzerdatenbank: %s", e)
            return self.send_error_json(f"Datenbankfehler: {e}", 500)

        try:
            # Accounts
            if path == "/api/accounts":
                name = (body.get("name") or "").strip()
                if not name:
                    return self.send_error_json("Kontoname erforderlich")
                include_net_worth = 1 if body.get("include_in_net_worth", True) else 0
                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO accounts (
                        name, account_type, initial_balance, currency, color, icon, include_in_net_worth,
                        fints_blz, fints_server, fints_user_id, fints_iban, fints_tan_medium, fints_secfunc
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    name,
                    body.get("account_type", "checking"),
                    float(body.get("initial_balance", 0.0)),
                    body.get("currency", "EUR"),
                    body.get("color", "#3b82f6"),
                    body.get("icon", "landmark"),
                    include_net_worth,
                    (body.get("fints_blz") or "").strip(),
                    (body.get("fints_server") or "").strip(),
                    (body.get("fints_user_id") or "").strip(),
                    (body.get("fints_iban") or "").strip(),
                    (body.get("fints_tan_medium") or "").strip(),
                    (body.get("fints_secfunc") or "").strip()
                ))
                conn.commit()
                return self.send_json({"id": cur.lastrowid, "message": "Konto erstellt"})

            # FinTS Endpoints
            if path == "/api/fints/discover":
                blz = (body.get("blz") or "").strip()
                user_id = (body.get("user_id") or "").strip()
                pin = (body.get("pin") or "").strip()
                server = (body.get("server") or "").strip()
                # Bei discover_bank_info grundsätzlich keinen veralteten Cache erzwingen,
                # um veraltete BPDs/Sessions nach Konfigurations- oder Produkt-ID-Änderungen zu vermeiden.
                from_data = None
                account_id = body.get("account_id")
                if account_id and (not pin or not blz or not server or not user_id):
                    cur = conn.cursor()
                    cur.execute("SELECT * FROM accounts WHERE id = ?", (int(account_id),))
                    row = cur.fetchone()
                    if row:
                        blz = blz or row["fints_blz"] or ""
                        server = server or row["fints_server"] or ""
                        user_id = user_id or row["fints_user_id"] or ""
                if not blz or not user_id or not server:
                    return self.send_error_json("BLZ, Server und Benutzerkennung erforderlich")
                if not pin:
                    return self.send_error_json("Bitte gib deine Banking-PIN für die Verbindungsprüfung ein.")
                res = discover_bank_info(blz, user_id, pin, server, from_data=from_data)
                if "error" in res:
                    return self.send_error_json(res["error"])
                
                # If account_id was given and discovery yielded state data, update account fints_data
                if account_id and res.get("fints_data"):
                    try:
                        cur = conn.cursor()
                        cur.execute("UPDATE accounts SET fints_data = ? WHERE id = ?", (res["fints_data"], int(account_id)))
                        conn.commit()
                    except Exception as e:
                        print(f"[WARN] Failed to persist fints_data during discover: {e}")
                
                # Do not expose raw binary blob in JSON response
                res.pop("fints_data", None)
                return self.send_json(res)

            if path == "/api/fints/sync/start":
                account_id = body.get("account_id")
                if not account_id:
                    return self.send_error_json("account_id erforderlich")
                pin = (body.get("pin") or "").strip()
                if not pin:
                    return self.send_error_json("Bitte gib deine Banking-PIN für die Synchronisation ein.")
                days = body.get("days", 90)
                try:
                    logger.info("FinTS: Starte Synchronisation für Konto ID %s (Zeitraum: %s Tage)", account_id, days)
                    u_id = user["id"]
                    u_key = user["key"]
                    task_id = start_sync_task(
                        int(account_id),
                        pin=pin,
                        days=days,
                        conn_factory=lambda: get_user_db_connection(u_id, u_key),
                        on_finish=lambda: persist_user_db(u_id, u_key)
                    )
                    return self.send_json({"task_id": task_id, "status": "started"})
                except Exception as e:
                    logger.error("FinTS: Synchronisationsstart fehlgeschlagen für Konto ID %s: %s", account_id, e)
                    return self.send_error_json(str(e))

            if path == "/api/fints/sync/submit-tan":
                task_id = body.get("task_id")
                tan = body.get("tan")
                if not task_id or tan is None:
                    return self.send_error_json("task_id und tan erforderlich")
                logger.info("FinTS: TAN für Task %s übermittelt", task_id)
                ok, msg = submit_tan(task_id, tan)
                if not ok:
                    logger.warning("FinTS: TAN-Übermittlung abgelehnt für Task %s: %s", task_id, msg)
                    return self.send_error_json(msg)
                return self.send_json({"message": msg})

            if path == "/api/fints/sync/cancel":
                task_id = body.get("task_id")
                if not task_id:
                    return self.send_error_json("task_id erforderlich")
                logger.info("FinTS: Synchronisation für Task %s abgebrochen", task_id)
                cancel_sync(task_id)
                return self.send_json({"message": "Synchronisation abgebrochen"})

            # Categories
            if path == "/api/categories":
                name = body.get("name", "").strip()
                if not name:
                    return self.send_error_json("Kategoriename erforderlich")
                
                parent_id = body.get("parent_id")
                if parent_id in ("", "none", "null", None):
                    parent_id = None
                else:
                    parent_id = int(parent_id)

                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO categories (name, type, icon, color, is_transfer, parent_id)
                    VALUES (?, ?, ?, ?, ?, ?)
                """, (
                    name,
                    body.get("type", "expense"),
                    body.get("icon", "tag"),
                    body.get("color", "#6b7280"),
                    1 if body.get("is_transfer") else 0,
                    parent_id
                ))
                conn.commit()
                return self.send_json({"id": cur.lastrowid, "message": "Kategorie erstellt"})

            # Labels
            if path == "/api/labels":
                name = body.get("name", "").strip()
                if not name:
                    return self.send_error_json("Labelname erforderlich")
                cur = conn.cursor()
                try:
                    cur.execute("""
                        INSERT INTO labels (name, color, is_person)
                        VALUES (?, ?, ?)
                    """, (
                        name,
                        body.get("color", "#8b5cf6"),
                        1 if body.get("is_person") else 0
                    ))
                    conn.commit()
                    return self.send_json({"id": cur.lastrowid, "message": "Label erstellt"})
                except Exception:
                    return self.send_error_json("Label existiert bereits")

            # Category Rules
            if path == "/api/rules":
                name = body.get("name", "").strip()
                pattern = body.get("match_pattern", "").strip()
                payee_pattern = body.get("payee_pattern", "").strip()
                purpose_pattern = body.get("purpose_pattern", "").strip()
                target_amount = float(body.get("target_amount")) if body.get("target_amount") is not None and body.get("target_amount") != "" else None
                min_amount = float(body.get("min_amount")) if body.get("min_amount") is not None and body.get("min_amount") != "" else None
                max_amount = float(body.get("max_amount")) if body.get("max_amount") is not None and body.get("max_amount") != "" else None

                if not name:
                    return self.send_error_json("Regelname erforderlich")
                if not pattern and not payee_pattern and not purpose_pattern and target_amount is None and min_amount is None and max_amount is None:
                    return self.send_error_json("Suchmuster oder Betragsprüfung erforderlich")

                is_transfer = 1 if body.get("is_transfer") in (True, 1, "1", "true") else 0
                transfer_account_id = body.get("transfer_account_id")
                create_counterpart = 1 if body.get("create_counterpart") in (True, 1, "1", "true") else 0

                if is_transfer:
                    if transfer_account_id in ("", "none", "null", None):
                        return self.send_error_json("Bei einer Umbuchung muss ein Gegenkonto angegeben werden")
                    transfer_account_id = int(transfer_account_id)
                else:
                    transfer_account_id = None
                    create_counterpart = 0

                is_active = 1 if body.get("is_active", True) in (True, 1, "1", "true") else 0

                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO rules (name, match_field, match_type, match_pattern, payee_pattern, purpose_pattern, category_id, is_transfer, transfer_account_id, create_counterpart, is_active, labels_json, priority, target_amount, amount_mode, min_amount, max_amount, day_of_month, day_tolerance)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    name,
                    body.get("match_field", "either"),
                    body.get("match_type", "contains"),
                    pattern,
                    payee_pattern,
                    purpose_pattern,
                    body.get("category_id") or None,
                    is_transfer,
                    transfer_account_id,
                    create_counterpart,
                    is_active,
                    json.dumps(body.get("labels", [])),
                    int(body.get("priority", 0)),
                    target_amount,
                    body.get("amount_mode", "exact"),
                    min_amount,
                    max_amount,
                    int(body.get("day_of_month")) if body.get("day_of_month") else None,
                    int(body.get("day_tolerance")) if body.get("day_tolerance") else 0
                ))
                rule_id = cur.lastrowid
                conn.commit()
                logger.info("Kategorieregel '%s' (ID: %d) erstellt", name, rule_id)
                return self.send_json({"id": rule_id, "message": "Regel erstellt"})

            # Recurring Rules
            if path == "/api/recurring-rules":
                name = body.get("name", "").strip()
                pattern = body.get("match_pattern", "").strip()
                payee_pattern = body.get("payee_pattern", "").strip()
                purpose_pattern = body.get("purpose_pattern", "").strip()
                target_amount = float(body.get("target_amount")) if body.get("target_amount") is not None and body.get("target_amount") != "" else None
                if not name:
                    return self.send_error_json("Regelname erforderlich")

                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO recurring_rules (name, match_field, match_type, match_pattern, payee_pattern, purpose_pattern, target_amount, amount_mode, day_of_month, day_tolerance, recurrence_interval, category_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    name,
                    body.get("match_field", "either"),
                    body.get("match_type", "contains"),
                    pattern,
                    payee_pattern,
                    purpose_pattern,
                    target_amount,
                    body.get("amount_mode", "exact"),
                    int(body.get("day_of_month")) if body.get("day_of_month") else None,
                    int(body.get("day_tolerance")) if body.get("day_tolerance") else 3,
                    body.get("recurrence_interval", "monthly"),
                    body.get("category_id") or None
                ))
                rec_id = cur.lastrowid
                conn.commit()
                logger.info("Dauerauftrags-Erkennungsregel '%s' (ID: %d) erstellt", name, rec_id)
                return self.send_json({"id": rec_id, "message": "Regelmäßige Regel erstellt"})

            # Rules retroactive apply
            if path == "/api/rules/apply":
                # Regeln dürfen unter keinen Umständen Buchungen überschreiben, die bereits eine Kategorie haben!
                count = retroactively_apply_rules(conn, only_uncategorized=True)
                logger.info("Kategorieregeln nachträglich ausgeführt: %d Buchungen aktualisiert", count)
                return self.send_json({"updated": count, "message": f"{count} Buchungen aktualisiert"})

            # Test rule against a transaction
            if path == "/api/rules/test":
                rule_input = body.get("rule")
                tx_input = body.get("transaction")
                rule_type = body.get("rule_type", "category")

                amt = 0.0
                date_str = ""
                payee = ""
                purpose = ""

                if isinstance(tx_input, dict):
                    amt = float(tx_input.get("amount", 0.0))
                    date_str = tx_input.get("date", "")
                    payee = tx_input.get("payee", "")
                    purpose = tx_input.get("purpose", "")
                elif isinstance(tx_input, (int, str)) and str(tx_input).isdigit():
                    tx_id = int(tx_input)
                    cur = conn.cursor()
                    cur.execute("SELECT amount, date, payee, purpose FROM transactions WHERE id = ?", (tx_id,))
                    row = cur.fetchone()
                    if row:
                        amt = float(row["amount"])
                        date_str = row["date"] or ""
                        payee = row["payee"] or ""
                        purpose = row["purpose"] or ""
                elif body.get("tx_id"):
                    cur = conn.cursor()
                    cur.execute("SELECT amount, date, payee, purpose FROM transactions WHERE id = ?", (int(body["tx_id"]),))
                    row = cur.fetchone()
                    if row:
                        amt = float(row["amount"])
                        date_str = row["date"] or ""
                        payee = row["payee"] or ""
                        purpose = row["purpose"] or ""

                if rule_input == "all" or rule_input is None:
                    cur = conn.cursor()
                    cur.execute("SELECT * FROM rules ORDER BY priority DESC, id ASC")
                    cat_rules = [dict(r) for r in cur.fetchall()]

                    cur.execute("SELECT * FROM recurring_rules ORDER BY id ASC")
                    rec_rules = [dict(r) for r in cur.fetchall()]

                    cat_results = [explain_rule_match(r, amt, date_str, payee, purpose) for r in cat_rules]
                    rec_results = [explain_rule_match(r, amt, date_str, payee, purpose) for r in rec_rules]

                    matched_cat = next((res for res in cat_results if res['matched']), None)
                    matched_rec = next((res for res in rec_results if res['matched']), None)

                    return self.send_json({
                        'mode': 'all',
                        'matched': bool(matched_cat or matched_rec),
                        'matched_category_rule': matched_cat,
                        'matched_recurring_rule': matched_rec,
                        'category_rules_results': cat_results,
                        'recurring_rules_results': rec_results
                    })

                rule_data = None
                if isinstance(rule_input, dict):
                    rule_data = rule_input
                elif isinstance(rule_input, (int, str)):
                    s_rule = str(rule_input)
                    cur = conn.cursor()
                    if s_rule.startswith("rec_"):
                        rid = int(s_rule.replace("rec_", ""))
                        cur.execute("SELECT * FROM recurring_rules WHERE id = ?", (rid,))
                    elif s_rule.startswith("cat_"):
                        rid = int(s_rule.replace("cat_", ""))
                        cur.execute("SELECT * FROM rules WHERE id = ?", (rid,))
                    elif s_rule.isdigit():
                        rid = int(s_rule)
                        if rule_type == "recurring":
                            cur.execute("SELECT * FROM recurring_rules WHERE id = ?", (rid,))
                        else:
                            cur.execute("SELECT * FROM rules WHERE id = ?", (rid,))
                    row = cur.fetchone()
                    if row:
                        rule_data = dict(row)

                if not rule_data:
                    return self.send_error_json("Ausgewählte Regel nicht gefunden")

                res = explain_rule_match(rule_data, amt, date_str, payee, purpose)
                return self.send_json(res)

            # Payees CRUD
            if path == "/api/payees":
                name = (body.get("name") or "").strip()
                pattern = (body.get("pattern") or "").strip()
                default_category_id = body.get("default_category_id")
                if default_category_id in ("", "none", "null", None):
                    default_category_id = None
                else:
                    default_category_id = int(default_category_id)
                order_url_template = (body.get("order_url_template") or "").strip()
                order_id_regex = (body.get("order_id_regex") or "").strip()

                if not name:
                    return self.send_error_json("Name ist erforderlich")
                if not pattern:
                    return self.send_error_json("Muster/Pattern ist erforderlich")

                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO payees (name, pattern, default_category_id, order_url_template, order_id_regex)
                    VALUES (?, ?, ?, ?, ?)
                """, (name, pattern, default_category_id, order_url_template, order_id_regex))
                payee_id = cur.lastrowid
                conn.commit()
                return self.send_json({"id": payee_id, "message": "Zahlungsempfänger erstellt"})

            # Payees retroactive apply
            if path == "/api/payees/apply":
                count = retroactively_apply_payees(conn)
                return self.send_json({"updated": count, "message": f"{count} Buchungen mit Zahlungsempfängern verknüpft"})

            # Recurring rules retroactive apply
            if path == "/api/recurring-rules/apply":
                count = retroactively_apply_recurring_rules(conn)
                return self.send_json({"updated": count, "message": f"{count} Buchungen als regelmäßig markiert"})

            # Manual Transaction
            if path == "/api/transactions":
                account_id = body.get("account_id")
                date_str = body.get("date") or datetime.today().strftime('%Y-%m-%d')
                amount = float(body.get("amount", 0.0))
                payee = body.get("payee", "").strip()
                purpose = body.get("purpose", "").strip()
                category_id = body.get("category_id") or None
                is_transfer = 1 if body.get("is_transfer") else 0
                is_recurring = 1 if body.get("is_recurring") else 0
                recurrence_interval = body.get("recurrence_interval", "monthly")
                notes = str(body.get("notes", "") or "").strip()
                if len(notes) > 255:
                    return self.send_error_json("Notiz darf maximal 255 Zeichen lang sein (aktuell: %d)" % len(notes))

                # Payee matching / override
                payee_id = body.get("payee_id")
                if payee_id in ("", "none", "null", None):
                    matched_p = match_payee(conn, payee, purpose)
                    payee_id = matched_p['id'] if matched_p else None
                    if not category_id and matched_p and matched_p['default_category_id']:
                        category_id = matched_p['default_category_id']
                else:
                    payee_id = int(payee_id)
                
                transfer_account_id = body.get("transfer_account_id")
                if transfer_account_id in ("", "none", "null", None):
                    transfer_account_id = None
                else:
                    transfer_account_id = int(transfer_account_id)
                
                create_counterpart = bool(body.get("create_counterpart", True))

                if not account_id:
                    return self.send_error_json("Konto muss ausgewählt werden")

                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, is_recurring, recurrence_interval, notes, payee_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (account_id, date_str, amount, payee, purpose, category_id, is_transfer, transfer_account_id, is_recurring, recurrence_interval, notes, payee_id))
                tx_id = cur.lastrowid

                # If marked as recurring, ensure a recurring_rule exists
                if is_recurring:
                    ensure_recurring_rule_for_tx(conn, payee, purpose, amount, date_str, recurrence_interval, category_id)

                # Counterpart transaction
                if is_transfer and transfer_account_id and create_counterpart and transfer_account_id != int(account_id):
                    cur.execute("SELECT name FROM accounts WHERE id = ?", (account_id,))
                    src_acc_row = cur.fetchone()
                    src_acc_name = src_acc_row[0] if src_acc_row else "Konto"

                    counter_amount = -amount
                    counter_payee = payee or f"Umbuchung von {src_acc_name}"
                    counter_purpose = purpose or f"Umbuchung von {src_acc_name}"

                    cur.execute("""
                        INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id, is_recurring, recurrence_interval, notes, payee_id)
                        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
                    """, (transfer_account_id, date_str, counter_amount, counter_payee, counter_purpose, category_id, account_id, tx_id, is_recurring, recurrence_interval, notes, payee_id))
                    counter_id = cur.lastrowid

                    cur.execute("UPDATE transactions SET transfer_tx_id = ? WHERE id = ?", (counter_id, tx_id))

                # Labels
                for lid in body.get("labels", []):
                    cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id, lid))

                # Amortization link
                amort_inst_id = body.get("amortization_installment_id")
                if amort_inst_id:
                    try:
                        inst_id = int(amort_inst_id)
                        cur.execute("SELECT plan_id FROM amortization_installments WHERE id = ?", (inst_id,))
                        row = cur.fetchone()
                        if row:
                            from .amortization import link_transaction_to_installment
                            link_transaction_to_installment(conn, row[0], inst_id, tx_id)
                    except Exception as e:
                        print("Error linking amortization on create:", e)

                conn.commit()
                logger.info("Manuelle Buchung ID %d erstellt (Konto: %s, Betrag: %.2f €)", tx_id, account_id, amount)
                return self.send_json({"id": tx_id, "message": "Buchung gespeichert"})

            # Batch apply rules to transactions
            if path == "/api/transactions/apply-rules":
                ids = body.get("ids", [])
                if not ids or not isinstance(ids, list):
                    return self.send_error_json("Keine Buchungen ausgewählt")
                result = apply_rules_to_selected_txs(conn, ids)
                logger.info("Regeln auf %d Buchungen angewendet (%d geändert)", len(ids), result.get("updated", 0))
                return self.send_json(result)

            # Batch delete transactions
            if path == "/api/transactions/batch-delete":
                ids = body.get("ids", [])
                if ids:
                    placeholders = ",".join("?" * len(ids))
                    conn.execute(f"DELETE FROM transactions WHERE id IN ({placeholders})", ids)
                    # Clean up orphaned split_originals whose parts are all deleted
                    conn.execute("DELETE FROM split_originals WHERE id NOT IN (SELECT DISTINCT split_parent_id FROM transactions WHERE split_parent_id IS NOT NULL)")
                    conn.commit()
                    logger.info("%d Buchungen per Stapellöschung gelöscht", len(ids))
                return self.send_json({"message": f"{len(ids)} Buchungen gelöscht"})

            # Batch update transactions
            if path == "/api/transactions/batch-update":
                ids = body.get("ids", [])
                if not ids or not isinstance(ids, list):
                    return self.send_error_json("Keine Buchungen ausgewählt")

                update_category = bool(body.get("update_category"))
                update_labels = bool(body.get("update_labels"))
                update_transfer = bool(body.get("update_transfer"))

                if not (update_category or update_labels or update_transfer):
                    return self.send_error_json("Keine Änderungen zum Speichern ausgewählt")

                raw_cat_id = body.get("category_id")
                category_id = None
                if update_category:
                    if raw_cat_id not in ("", "none", "null", None):
                        try:
                            category_id = int(raw_cat_id)
                        except (ValueError, TypeError):
                            category_id = None

                label_mode = body.get("label_mode", "add")  # "add", "replace", "remove"
                raw_labels = body.get("labels", [])
                labels_to_apply = []
                if update_labels and isinstance(raw_labels, list):
                    for l in raw_labels:
                        try:
                            labels_to_apply.append(int(l))
                        except (ValueError, TypeError):
                            pass

                is_transfer = 1 if body.get("is_transfer") else 0
                raw_transfer_acc = body.get("transfer_account_id")
                transfer_account_id = None
                if update_transfer and is_transfer:
                    if raw_transfer_acc not in ("", "none", "null", None):
                        try:
                            transfer_account_id = int(raw_transfer_acc)
                        except (ValueError, TypeError):
                            transfer_account_id = None
                create_counterpart = bool(body.get("create_counterpart", True))

                cur = conn.cursor()
                updated_count = 0

                for tx_id in ids:
                    try:
                        tx_id_int = int(tx_id)
                    except (ValueError, TypeError):
                        continue

                    cur.execute("SELECT * FROM transactions WHERE id = ?", (tx_id_int,))
                    tx = cur.fetchone()
                    if not tx:
                        continue

                    tx = dict(tx)
                    updated_count += 1

                    # 1. Update Category
                    if update_category:
                        cur.execute("UPDATE transactions SET category_id = ? WHERE id = ?", (category_id, tx_id_int))
                        if tx["transfer_tx_id"]:
                            cur.execute("UPDATE transactions SET category_id = ? WHERE id = ?", (category_id, tx["transfer_tx_id"]))

                    # 2. Update Labels
                    if update_labels:
                        if label_mode == "replace":
                            cur.execute("DELETE FROM transaction_labels WHERE transaction_id = ?", (tx_id_int,))
                            for lid in labels_to_apply:
                                cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id_int, lid))
                        elif label_mode == "add":
                            for lid in labels_to_apply:
                                cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id_int, lid))
                        elif label_mode == "remove":
                            for lid in labels_to_apply:
                                cur.execute("DELETE FROM transaction_labels WHERE transaction_id = ? AND label_id = ?", (tx_id_int, lid))

                    # 3. Update Transfer
                    if update_transfer:
                        if not is_transfer:
                            if tx["transfer_tx_id"]:
                                cur.execute("UPDATE transactions SET transfer_tx_id = NULL WHERE id = ?", (tx["transfer_tx_id"],))
                            cur.execute("""
                                UPDATE transactions 
                                SET is_transfer = 0, transfer_account_id = NULL, transfer_tx_id = NULL 
                                WHERE id = ?
                            """, (tx_id_int,))
                        else:
                            cur.execute("""
                                UPDATE transactions 
                                SET is_transfer = 1, transfer_account_id = ? 
                                WHERE id = ?
                            """, (transfer_account_id, tx_id_int))

                            existing_counter_id = tx["transfer_tx_id"]
                            if existing_counter_id:
                                cur.execute("""
                                    UPDATE transactions
                                    SET is_transfer = 1, transfer_account_id = ?
                                    WHERE id = ?
                                """, (tx["account_id"], existing_counter_id))
                            elif transfer_account_id and create_counterpart and transfer_account_id != tx["account_id"]:
                                cur.execute("SELECT name FROM accounts WHERE id = ?", (tx["account_id"],))
                                src_acc_row = cur.fetchone()
                                src_acc_name = src_acc_row[0] if src_acc_row else "Konto"

                                counter_amount = -float(tx["amount"])
                                counter_payee = tx["payee"] or f"Umbuchung von {src_acc_name}"
                                counter_purpose = tx["purpose"] or f"Umbuchung von {src_acc_name}"
                                effective_cat_id = category_id if update_category else tx["category_id"]

                                cur.execute("""
                                    INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id, is_recurring, recurrence_interval, notes)
                                    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
                                """, (
                                    transfer_account_id,
                                    tx["date"],
                                    counter_amount,
                                    counter_payee,
                                    counter_purpose,
                                    effective_cat_id,
                                    tx["account_id"],
                                    tx_id_int,
                                    tx["is_recurring"],
                                    tx["recurrence_interval"],
                                    tx["notes"]
                                ))
                                new_counter_id = cur.lastrowid
                                cur.execute("UPDATE transactions SET transfer_tx_id = ? WHERE id = ?", (new_counter_id, tx_id_int))

                conn.commit()
                logger.info("Stapelaktualisierung für %d Buchungen erfolgreich durchgeführt", updated_count)
                return self.send_json({"updated": updated_count, "message": f"{updated_count} Buchungen erfolgreich aktualisiert"})

            # Import Preview
            if path == "/api/import/preview":
                account_id = body.get("account_id")
                csv_text = body.get("csv_text", "")
                delimiter = body.get("delimiter")
                date_format = body.get("date_format")
                decimal_sep = body.get("decimal_sep")
                res = preview_csv(conn, csv_text, account_id, delimiter, date_format, decimal_sep)
                return self.send_json(res)

            # Import Execute
            if path == "/api/import/execute":
                account_id = body.get("account_id")
                csv_text = body.get("csv_text", "")
                mapping = body.get("mapping", {})
                if not account_id:
                    return self.send_error_json("Konto auswählen!")
                if not csv_text:
                    return self.send_error_json("Keine CSV-Daten empfangen!")
                result = execute_import(conn, account_id, csv_text, mapping)
                return self.send_json(result)

            # Save Import Profile
            if path == "/api/import/profiles":
                name = body.get("name")
                if not name:
                    return self.send_error_json("Profilname erforderlich")
                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO import_profiles (name, delimiter, date_format, decimal_sep, col_date, col_payee, col_purpose, col_amount, col_credit, col_debit)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    name,
                    body.get("delimiter", ";"),
                    body.get("date_format", "%d.%m.%Y"),
                    body.get("decimal_sep", ","),
                    body.get("col_date", ""),
                    body.get("col_payee", ""),
                    body.get("col_purpose", ""),
                    body.get("col_amount", ""),
                    body.get("col_credit", ""),
                    body.get("col_debit", "")
                ))
                conn.commit()
                return self.send_json({"id": cur.lastrowid, "message": "Profil gespeichert"})

            # Save Filter Preset
            if path == "/api/filters":
                name = body.get("name", "").strip()
                if not name:
                    return self.send_error_json("Filtername erforderlich")
                
                amt_val = body.get("amount")
                if amt_val in ("", None):
                    amt_val = None
                else:
                    try:
                        amt_val = float(amt_val)
                    except Exception:
                        amt_val = None

                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO saved_filters (name, period, start_date, end_date, account_id, category_ids_json, label_ids_json, search, amount, amount_mode)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    name,
                    body.get("period", "all"),
                    body.get("start_date", ""),
                    body.get("end_date", ""),
                    body.get("account_id") or None,
                    json.dumps(body.get("category_ids", [])),
                    json.dumps(body.get("label_ids", [])),
                    body.get("search", ""),
                    amt_val,
                    body.get("amount_mode", "exact")
                ))
                conn.commit()
                return self.send_json({"id": cur.lastrowid, "message": "Filter gespeichert"})

            # Report Presets
            if path == "/api/report-presets":
                name = (body.get("name") or "").strip()
                if not name:
                    return self.send_error_json("Name ist erforderlich", 400)
                
                label_ids = body.get("label_ids", [])
                category_ids = body.get("category_ids", [])
                
                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO report_presets (name, label_ids_json, category_ids_json)
                    VALUES (?, ?, ?)
                    ON CONFLICT(name) DO UPDATE SET
                        label_ids_json = excluded.label_ids_json,
                        category_ids_json = excluded.category_ids_json
                """, (
                    name,
                    json.dumps(label_ids),
                    json.dumps(category_ids)
                ))
                conn.commit()
                preset_id = cur.lastrowid
                if not preset_id:
                    cur.execute("SELECT id FROM report_presets WHERE name = ?", (name,))
                    row = cur.fetchone()
                    if row:
                        preset_id = row["id"]
                return self.send_json({"id": preset_id, "name": name, "label_ids": label_ids, "category_ids": category_ids, "message": "Berichts-Preset gespeichert"})

            # Budgets
            if path == "/api/budgets":
                cur = conn.cursor()
                category_id = body.get("category_id")
                amount = float(body.get("amount", 0.0))
                period = body.get("period", "monthly")
                rollover_enabled = 1 if body.get("rollover_enabled") in (True, 1, "1", "true") else 0
                rollover_start_date = body.get("rollover_start_date") or None
                initial_balance = float(body.get("initial_balance", 0.0) or 0.0)
                if category_id:
                    cur.execute("""
                        INSERT INTO budgets (category_id, amount, period, rollover_enabled, rollover_start_date, initial_balance)
                        VALUES (?, ?, ?, ?, ?, ?)
                        ON CONFLICT (category_id) DO UPDATE SET 
                            amount = ?, 
                            period = ?,
                            rollover_enabled = ?,
                            rollover_start_date = ?,
                            initial_balance = ?
                    """, (
                        category_id, amount, period, rollover_enabled, rollover_start_date, initial_balance,
                        amount, period, rollover_enabled, rollover_start_date, initial_balance
                    ))
                    conn.commit()
                return self.send_json({"message": "Budget gespeichert"})

            # Split Transaction
            if path.startswith("/api/transactions/") and path.endswith("/split"):
                tx_id = int(path.split("/")[-2])
                parts = body.get("parts", [])
                
                cur = conn.cursor()
                cur.execute("SELECT * FROM transactions WHERE id = ?", (tx_id,))
                orig = cur.fetchone()
                if not orig:
                    return self.send_error_json("Transaktion nicht gefunden", 404)
                
                orig = dict(orig)
                total_parts = sum(float(p.get("amount", 0.0)) for p in parts)
                if round(total_parts, 2) != round(orig['amount'], 2):
                    return self.send_error_json(f"Summe der Teile ({round(total_parts, 2)}) stimmt nicht mit Original ({round(orig['amount'], 2)}) überein.")

                from .database import generate_tx_hash

                split_original_id = orig.get("split_parent_id")
                if not split_original_id:
                    orig_h = orig.get('hash') or generate_tx_hash(orig['account_id'], orig['date'], orig['amount'], orig['payee'], orig['purpose'])
                    cur.execute("""
                        INSERT INTO split_originals (original_hash, account_id, date, amount, payee, purpose, category_id, notes, payee_id)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, (
                        orig_h,
                        orig['account_id'],
                        orig['date'],
                        orig['amount'],
                        orig['payee'],
                        orig['purpose'],
                        orig['category_id'],
                        orig['notes'],
                        orig.get('payee_id')
                    ))
                    split_original_id = cur.lastrowid

                cur.execute("DELETE FROM transactions WHERE id = ?", (tx_id,))
                
                for p in parts:
                    part_purpose = p.get("purpose") if p.get("purpose") is not None else orig['purpose']
                    part_payee = orig['payee']
                    part_cat = p.get("category_id") or None
                    # match payee for split part
                    part_matched = match_payee(conn, part_payee, part_purpose)
                    part_payee_id = part_matched['id'] if part_matched else orig.get('payee_id')
                    if not part_cat and part_matched and part_matched['default_category_id']:
                        part_cat = part_matched['default_category_id']

                    cur.execute("""
                        INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, is_recurring, recurrence_interval, notes, hash, payee_id, split_parent_id)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, (
                        orig['account_id'],
                        orig['date'],
                        float(p.get("amount", 0.0)),
                        part_payee,
                        part_purpose,
                        part_cat,
                        orig['is_transfer'],
                        orig['is_recurring'],
                        orig['recurrence_interval'],
                        orig['notes'],
                        generate_tx_hash(orig['account_id'], orig['date'], float(p.get("amount", 0.0)), part_payee, part_purpose),
                        part_payee_id,
                        split_original_id
                    ))
                    new_id = cur.lastrowid
                    for lid in p.get("labels", []):
                        cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (new_id, lid))
                
                conn.commit()
                return self.send_json({"message": f"Transaktion in {len(parts)} Teile aufgeteilt", "split_parent_id": split_original_id})

            # Unsplit Transaction (restore original transaction and delete split parts)
            if (path.startswith("/api/transactions/") and path.endswith("/unsplit")) or path == "/api/transactions/unsplit":
                tx_id = None
                split_parent_id = body.get("split_parent_id")
                if path.startswith("/api/transactions/") and path.endswith("/unsplit"):
                    parts_url = path.strip("/").split("/")
                    if len(parts_url) >= 3 and parts_url[2].isdigit():
                        tx_id = int(parts_url[2])

                cur = conn.cursor()
                if not split_parent_id and tx_id:
                    cur.execute("SELECT split_parent_id FROM transactions WHERE id = ?", (tx_id,))
                    row = cur.fetchone()
                    if row and row["split_parent_id"]:
                        split_parent_id = row["split_parent_id"]

                if not split_parent_id:
                    return self.send_error_json("Keine Aufteilung für diese Buchung gefunden", 400)

                cur.execute("SELECT * FROM split_originals WHERE id = ?", (split_parent_id,))
                orig = cur.fetchone()
                if not orig:
                    return self.send_error_json("Originalbuchung nicht gefunden", 404)
                orig = dict(orig)

                # Delete all current split parts for this split_parent_id
                cur.execute("DELETE FROM transactions WHERE split_parent_id = ?", (split_parent_id,))

                # Restore original transaction
                cur.execute("""
                    INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, notes, hash, payee_id, split_parent_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
                """, (
                    orig['account_id'],
                    orig['date'],
                    orig['amount'],
                    orig['payee'],
                    orig['purpose'],
                    orig['category_id'],
                    orig['notes'],
                    orig['original_hash'],
                    orig['payee_id']
                ))
                new_orig_id = cur.lastrowid

                # Delete split_originals entry
                cur.execute("DELETE FROM split_originals WHERE id = ?", (split_parent_id,))
                conn.commit()

                return self.send_json({
                    "message": "Aufteilung erfolgreich rückgängig gemacht",
                    "restored_transaction_id": new_orig_id
                })

            # Seed Demo Data
            if path == "/api/demo-data":
                from .demo_seed import seed_realistic_demo_data
                count = seed_realistic_demo_data(conn)
                return self.send_json({"message": f"{count} realistische Testbuchungen erfolgreich generiert!"})

            # Restore Database Backup
            if path in ("/api/backup/restore", "/api/restore"):
                file_data_b64 = body.get("file_data")
                if not file_data_b64:
                    return self.send_error_json("Keine Dateidaten für die Wiederherstellung übergeben.")

                import base64
                import sqlite3
                import tempfile

                try:
                    if "," in file_data_b64:
                        file_data_b64 = file_data_b64.split(",", 1)[1]
                    raw_db_bytes = base64.b64decode(file_data_b64)
                except Exception as e:
                    return self.send_error_json(f"Fehler beim Dekodieren der Daten: {e}")

                if len(raw_db_bytes) < 100 or not raw_db_bytes.startswith(b"SQLite format 3\x00"):
                    return self.send_error_json("Die hochgeladene Datei ist keine gültige SQLite-Datenbank.")

                temp_db = tempfile.NamedTemporaryFile(delete=False, suffix=".db")
                try:
                    temp_db.write(raw_db_bytes)
                    temp_db.close()

                    test_conn = sqlite3.connect(temp_db.name)
                    test_cur = test_conn.cursor()
                    test_cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
                    tables = [r[0] for r in test_cur.fetchall()]
                    test_conn.close()

                    if "transactions" not in tables or "accounts" not in tables:
                        return self.send_error_json("Die Datenbanksicherung enthält keine gültige VauKash-Datenstruktur.")

                    # Ensure WAL header bytes 18 & 19 are reset to 1 for in-memory DB compatibility
                    if len(raw_db_bytes) >= 100 and raw_db_bytes.startswith(b"SQLite format 3\x00"):
                        if raw_db_bytes[18] != 1 or raw_db_bytes[19] != 1:
                            ba = bytearray(raw_db_bytes)
                            ba[18] = 1
                            ba[19] = 1
                            raw_db_bytes = bytes(ba)

                    conn.deserialize(raw_db_bytes)
                    conn.execute("PRAGMA temp_store = MEMORY")
                    conn.execute("PRAGMA cache_size = -64000")
                    conn.execute("PRAGMA busy_timeout = 10000")
                    init_db_connection(conn)
                    persist_user_db(user["id"], user["key"])
                    logger.info("Benutzerdatenbank für User %s erfolgreich aus Backup wiederhergestellt (%d Bytes)", user["username"], len(raw_db_bytes))
                    return self.send_json({"message": "Sicherung erfolgreich in Benutzer-Datenbank wiederhergestellt!"})
                except Exception as e:
                    logger.error("Fehler beim Wiederherstellen der Benutzerdatenbank: %s", e)
                    return self.send_error_json(f"Fehler beim Wiederherstellen der Datenbank: {e}")
                finally:
                    if os.path.exists(temp_db.name):
                        try:
                            os.remove(temp_db.name)
                        except Exception:
                            pass

            # Amortization Plans POST API
            if path == "/api/amortization-plans":
                from .amortization import create_plan
                try:
                    plan_id = create_plan(conn, body)
                    return self.send_json({"id": plan_id, "message": "Tilgungsplan erfolgreich erstellt"})
                except ValueError as ve:
                    return self.send_error_json(str(ve))

            if path.startswith("/api/amortization-plans/") and path.endswith("/recalculate"):
                parts = path.strip("/").split("/")
                if len(parts) == 4 and parts[2].isdigit():
                    plan_id = int(parts[2])
                    from .amortization import recalculate_plan_installments
                    ok, msg = recalculate_plan_installments(conn, plan_id)
                    if not ok:
                        return self.send_error_json(msg, 400)
                    return self.send_json({"message": msg})

            if path.startswith("/api/amortization-plans/") and "/installments/" in path and path.endswith("/link"):
                parts = path.strip("/").split("/")
                if len(parts) == 6 and parts[2].isdigit() and parts[4].isdigit():
                    plan_id = int(parts[2])
                    inst_id = int(parts[4])
                    tx_id = body.get("transaction_id")
                    if tx_id: tx_id = int(tx_id)
                    from .amortization import link_transaction_to_installment
                    ok, msg = link_transaction_to_installment(conn, plan_id, inst_id, tx_id)
                    if not ok:
                        return self.send_error_json(msg)
                    return self.send_json({"message": msg})

            if path.startswith("/api/amortization-plans/") and "/installments/" in path and path.endswith("/create-transaction"):
                parts = path.strip("/").split("/")
                if len(parts) == 6 and parts[2].isdigit() and parts[4].isdigit():
                    plan_id = int(parts[2])
                    inst_id = int(parts[4])
                    acc_id = body.get("account_id")
                    cat_id = body.get("category_id")
                    from .amortization import create_transaction_for_installment
                    ok, res = create_transaction_for_installment(conn, plan_id, inst_id, acc_id, cat_id)
                    if not ok:
                        return self.send_error_json(res)
                    return self.send_json(res)

            # Data Quality Resolve Duplicates
            if path == "/api/data-quality/duplicates/resolve":
                resolutions = body.get("resolutions", [])
                if not resolutions and "keep_id" in body:
                    resolutions = [body]
                merge_metadata = body.get("merge_metadata", True)
                result = resolve_duplicates(conn, resolutions, merge_metadata=merge_metadata)
                return self.send_json(result)

            # Data Quality Ignore Duplicates (Mark as false positive)
            if path in ("/api/data-quality/duplicates/ignore", "/api/data-quality/duplicates/mark-false-positive"):
                tx_ids = body.get("tx_ids", [])
                pairs = body.get("pairs", [])
                result = ignore_duplicate_pairs(conn, tx_ids=tx_ids, pairs=pairs)
                return self.send_json(result)

            # Data Quality Apply Category Suggestions
            if path == "/api/data-quality/uncategorized/apply":
                assignments = body.get("assignments", [])
                if not assignments and "transaction_id" in body and "category_id" in body:
                    assignments = [body]
                auto_apply_rules = body.get("auto_apply_rules", True)
                result = apply_category_assignments(conn, assignments, auto_apply_rules=auto_apply_rules)
                return self.send_json(result)

            # Data Quality Clean Zero Amount Transactions
            if path == "/api/data-quality/clean-zero-amount":
                result = clean_zero_amount_transactions(conn)
                return self.send_json(result)

            self.send_error_json("Endpunkt nicht gefunden", 404)
        except Exception as e:
            traceback.print_exc()
            return self.send_error_json(f"Interner Serverfehler: {str(e)}", 500)
        finally:
            try:
                persist_user_db(user["id"], user["key"])
            except Exception as pe:
                logger.error("Fehler bei persist_user_db in do_POST: %s", pe)

    # =========================================================================
    # PUT Requests (Update)
    # =========================================================================
    def do_PUT(self):
        if not self.check_auth():
            return
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self.parse_body()

        user = self.get_current_user()
        if not user:
            return self.send_error_json("Authentifizierung erforderlich", 401)

        # Admin User Role Update: /api/admin/users/<id>/role
        if path.startswith("/api/admin/users/") and path.endswith("/role"):
            if user["role"] != "admin":
                return self.send_error_json("Zugriff verweigert: Nur für Administratoren", 403)
            target_user_id = path.split("/")[-2]
            new_role = body.get("role")
            if not new_role:
                return self.send_error_json("Rolle erforderlich")
            ok, msg = update_user_role(target_user_id, new_role)
            if not ok:
                return self.send_error_json(msg, 400)
            return self.send_json({"message": msg})

        # Admin User Status Update: /api/admin/users/<id>/status
        if path.startswith("/api/admin/users/") and path.endswith("/status"):
            if user["role"] != "admin":
                return self.send_error_json("Zugriff verweigert: Nur für Administratoren", 403)
            target_user_id = path.split("/")[-2]
            is_active = body.get("is_active")
            if is_active is None:
                return self.send_error_json("is_active erforderlich")
            ok, msg = update_user_status(target_user_id, bool(is_active))
            if not ok:
                return self.send_error_json(msg, 400)
            return self.send_json({"message": msg})

        try:
            conn = get_user_db_connection(user["id"], user["key"])
        except Exception as e:
            logger.error("Fehler beim Öffnen der Benutzerdatenbank: %s", e)
            return self.send_error_json(f"Datenbankfehler: {e}", 500)

        try:
            # Quick update note: /api/transactions/<id>/notes
            if path.startswith("/api/transactions/") and path.endswith("/notes"):
                parts = path.strip("/").split("/")
                if len(parts) == 4 and parts[2].isdigit():
                    tx_id = int(parts[2])
                    raw_notes = body.get("notes", "")
                    if raw_notes is None:
                        raw_notes = ""
                    notes_str = str(raw_notes).strip()
                    if len(notes_str) > 255:
                        return self.send_error_json("Notiz darf maximal 255 Zeichen lang sein (aktuell: %d)" % len(notes_str))

                    cur = conn.cursor()
                    cur.execute("UPDATE transactions SET notes = ? WHERE id = ?", (notes_str, tx_id))
                    if cur.rowcount == 0:
                        return self.send_error_json("Buchung nicht gefunden", 404)
                    conn.commit()
                    return self.send_json({"message": "Notiz gespeichert", "notes": notes_str, "id": tx_id})

            # Update Transaction: /api/transactions/<id>
            if path.startswith("/api/transactions/"):
                tx_id = int(path.split("/")[-1])
                raw_notes = body.get("notes", "")
                if raw_notes is None:
                    raw_notes = ""
                notes_str = str(raw_notes).strip()
                if len(notes_str) > 255:
                    return self.send_error_json("Notiz darf maximal 255 Zeichen lang sein (aktuell: %d)" % len(notes_str))

                is_transfer = 1 if body.get("is_transfer") else 0
                is_recurring = 1 if body.get("is_recurring") else 0
                recurrence_interval = body.get("recurrence_interval", "monthly")
                transfer_account_id = body.get("transfer_account_id")
                if transfer_account_id in ("", "none", "null", None):
                    transfer_account_id = None
                else:
                    transfer_account_id = int(transfer_account_id)

                payee_str = body.get("payee", "").strip()
                purpose_str = body.get("purpose", "").strip()
                cat_id = body.get("category_id") or None

                payee_id = body.get("payee_id")
                if payee_id in ("", "none", "null", None):
                    matched_p = match_payee(conn, payee_str, purpose_str)
                    payee_id = matched_p['id'] if matched_p else None
                    if not cat_id and matched_p and matched_p['default_category_id']:
                        cat_id = matched_p['default_category_id']
                else:
                    payee_id = int(payee_id)

                cur = conn.cursor()
                cur.execute("""
                    UPDATE transactions
                    SET account_id = ?, date = ?, amount = ?, payee = ?, purpose = ?, category_id = ?, is_transfer = ?, transfer_account_id = ?, is_recurring = ?, recurrence_interval = ?, notes = ?, payee_id = ?
                    WHERE id = ?
                """, (
                    body.get("account_id"),
                    body.get("date"),
                    float(body.get("amount", 0.0)),
                    payee_str,
                    purpose_str,
                    cat_id,
                    is_transfer,
                    transfer_account_id,
                    is_recurring,
                    recurrence_interval,
                    notes_str,
                    payee_id,
                    tx_id
                ))
                
                if is_recurring:
                    ensure_recurring_rule_for_tx(conn, body.get("payee"), body.get("purpose"), float(body.get("amount", 0.0)), body.get("date"), recurrence_interval, body.get("category_id"))

                cur.execute("SELECT transfer_tx_id FROM transactions WHERE id = ?", (tx_id,))
                c_row = cur.fetchone()
                existing_counter_id = c_row[0] if c_row else None

                if existing_counter_id:
                    cur.execute("""
                        UPDATE transactions
                        SET date = ?, amount = ?, transfer_account_id = ?, is_recurring = ?, recurrence_interval = ?
                        WHERE id = ?
                    """, (body.get("date"), -float(body.get("amount", 0.0)), body.get("account_id"), is_recurring, recurrence_interval, existing_counter_id))
                elif is_transfer and transfer_account_id and body.get("create_counterpart", False) and transfer_account_id != int(body.get("account_id")):
                    cur.execute("SELECT name FROM accounts WHERE id = ?", (body.get("account_id"),))
                    src_acc_row = cur.fetchone()
                    src_acc_name = src_acc_row[0] if src_acc_row else "Konto"

                    counter_amount = -float(body.get("amount", 0.0))
                    counter_payee = body.get("payee", "").strip() or f"Umbuchung von {src_acc_name}"
                    counter_purpose = body.get("purpose", "").strip() or f"Umbuchung von {src_acc_name}"

                    cur.execute("""
                        INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id, is_recurring, recurrence_interval, notes)
                        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
                    """, (transfer_account_id, body.get("date"), counter_amount, counter_payee, counter_purpose, body.get("category_id") or None, body.get("account_id"), tx_id, is_recurring, recurrence_interval, body.get("notes", "").strip()))
                    new_counter_id = cur.lastrowid
                    cur.execute("UPDATE transactions SET transfer_tx_id = ? WHERE id = ?", (new_counter_id, tx_id))

                if "labels" in body:
                    cur.execute("DELETE FROM transaction_labels WHERE transaction_id = ?", (tx_id,))
                    for lid in body["labels"]:
                        cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (tx_id, lid))

                if "amortization_installment_id" in body:
                    amort_inst_id = body.get("amortization_installment_id")
                    if amort_inst_id:
                        try:
                            inst_id = int(amort_inst_id)
                            cur.execute("SELECT plan_id FROM amortization_installments WHERE id = ?", (inst_id,))
                            row = cur.fetchone()
                            if row:
                                from .amortization import link_transaction_to_installment
                                link_transaction_to_installment(conn, row[0], inst_id, tx_id)
                        except Exception as e:
                            print("Error linking amortization on update:", e)
                    else:
                        cur.execute("UPDATE amortization_installments SET transaction_id = NULL, status = 'pending' WHERE transaction_id = ?", (tx_id,))

                conn.commit()
                return self.send_json({"message": "Buchung aktualisiert"})

            # Update Account: /api/accounts/<id>
            if path.startswith("/api/accounts/"):
                acc_id = int(path.split("/")[-1])
                include_net_worth = 1 if body.get("include_in_net_worth", True) else 0
                cur = conn.cursor()

                if body.get("target_balance") is not None and body.get("target_balance") != "":
                    try:
                        target_bal = float(str(body["target_balance"]).replace(",", "."))
                        target_mode = body.get("target_mode", "current")
                        if target_mode == "date" and body.get("target_date"):
                            t_date = str(body["target_date"])
                            cur.execute("SELECT COALESCE(SUM(amount), 0.0) FROM transactions WHERE account_id = ? AND date <= ?", (acc_id, t_date))
                        else:
                            cur.execute("SELECT COALESCE(SUM(amount), 0.0) FROM transactions WHERE account_id = ?", (acc_id,))
                        tx_sum = float(cur.fetchone()[0])
                        initial_bal = round(target_bal - tx_sum, 2)
                    except Exception:
                        initial_bal = float(body.get("initial_balance", 0.0))
                else:
                    initial_bal = float(body.get("initial_balance", 0.0))

                mapping_json = json.dumps(body.get("import_mapping", {})) if "import_mapping" in body else None

                if mapping_json is not None:
                    cur.execute("""
                        UPDATE accounts
                        SET name = ?, account_type = ?, initial_balance = ?, color = ?, icon = ?, include_in_net_worth = ?, import_mapping_json = ?
                        WHERE id = ?
                    """, (
                        body.get("name"),
                        body.get("account_type", "checking"),
                        initial_bal,
                        body.get("color", "#3b82f6"),
                        body.get("icon", "landmark"),
                        include_net_worth,
                        mapping_json,
                        acc_id
                    ))
                else:
                    cur.execute("""
                        UPDATE accounts
                        SET name = ?, account_type = ?, initial_balance = ?, color = ?, icon = ?, include_in_net_worth = ?
                        WHERE id = ?
                    """, (
                        body.get("name"),
                        body.get("account_type", "checking"),
                        initial_bal,
                        body.get("color", "#3b82f6"),
                        body.get("icon", "landmark"),
                        include_net_worth,
                        acc_id
                    ))

                # Update FinTS settings if present in body
                cur.execute("SELECT fints_blz, fints_server, fints_user_id FROM accounts WHERE id = ?", (acc_id,))
                old_acc = cur.fetchone()
                fints_updates = []
                fints_vals = []
                if "fints_blz" in body:
                    fints_updates.append("fints_blz = ?")
                    fints_vals.append(body.get("fints_blz", "").strip())
                if "fints_server" in body:
                    fints_updates.append("fints_server = ?")
                    fints_vals.append(body.get("fints_server", "").strip())
                if "fints_user_id" in body:
                    fints_updates.append("fints_user_id = ?")
                    fints_vals.append(body.get("fints_user_id", "").strip())
                if "fints_iban" in body:
                    fints_updates.append("fints_iban = ?")
                    fints_vals.append(body.get("fints_iban", "").strip())
                if "fints_secfunc" in body:
                    fints_updates.append("fints_secfunc = ?")
                    fints_vals.append(body.get("fints_secfunc", "").strip())
                if "fints_tan_medium" in body:
                    fints_updates.append("fints_tan_medium = ?")
                    fints_vals.append(body.get("fints_tan_medium", "").strip())

                # Invalidate cached fints_data if core connection parameters changed
                if old_acc:
                    new_blz = body.get("fints_blz", "").strip() if "fints_blz" in body else (old_acc["fints_blz"] or "")
                    new_server = body.get("fints_server", "").strip() if "fints_server" in body else (old_acc["fints_server"] or "")
                    new_user = body.get("fints_user_id", "").strip() if "fints_user_id" in body else (old_acc["fints_user_id"] or "")
                    if new_blz != (old_acc["fints_blz"] or "") or new_server != (old_acc["fints_server"] or "") or new_user != (old_acc["fints_user_id"] or ""):
                        fints_updates.append("fints_data = NULL")

                if fints_updates:
                    fints_vals.append(acc_id)
                    cur.execute(f"UPDATE accounts SET {', '.join(fints_updates)} WHERE id = ?", fints_vals)

                conn.commit()
                return self.send_json({"message": "Konto aktualisiert"})

            # Update Category: /api/categories/<id>
            if path.startswith("/api/categories/"):
                cat_id = int(path.split("/")[-1])
                parent_id = body.get("parent_id")
                if parent_id in ("", "none", "null", None):
                    parent_id = None
                else:
                    parent_id = int(parent_id)
                if parent_id == cat_id:
                    parent_id = None

                cur = conn.cursor()
                cur.execute("""
                    UPDATE categories
                    SET name = ?, type = ?, icon = ?, color = ?, is_transfer = ?, parent_id = ?
                    WHERE id = ?
                """, (
                    body.get("name"),
                    body.get("type", "expense"),
                    body.get("icon", "tag"),
                    body.get("color", "#6b7280"),
                    1 if body.get("is_transfer") else 0,
                    parent_id,
                    cat_id
                ))
                conn.commit()
                return self.send_json({"message": "Kategorie aktualisiert"})

            # Update Label: /api/labels/<id>
            if path.startswith("/api/labels/"):
                lbl_id = int(path.split("/")[-1])
                cur = conn.cursor()
                cur.execute("""
                    UPDATE labels
                    SET name = ?, color = ?, is_person = ?
                    WHERE id = ?
                """, (
                    body.get("name"),
                    body.get("color", "#8b5cf6"),
                    1 if body.get("is_person") else 0,
                    lbl_id
                ))
                conn.commit()
                return self.send_json({"message": "Label aktualisiert"})

            # Update Budget: /api/budgets/<id>
            if path.startswith("/api/budgets/"):
                bud_id = int(path.split("/")[-1])
                cur = conn.cursor()
                rollover_enabled = 1 if body.get("rollover_enabled") in (True, 1, "1", "true") else 0
                rollover_start_date = body.get("rollover_start_date") or None
                initial_balance = float(body.get("initial_balance", 0.0) or 0.0)
                cur.execute("""
                    UPDATE budgets
                    SET amount = ?, period = ?, rollover_enabled = ?, rollover_start_date = ?, initial_balance = ?
                    WHERE id = ?
                """, (
                    float(body.get("amount", 0.0)),
                    body.get("period", "monthly"),
                    rollover_enabled,
                    rollover_start_date,
                    initial_balance,
                    bud_id
                ))
                conn.commit()
                return self.send_json({"message": "Budget aktualisiert"})

            # Update Category Rule: /api/rules/<id>
            if path.startswith("/api/rules/"):
                rule_id = int(path.split("/")[-1])

                # Support quick toggle of is_active
                if list(body.keys()) == ["is_active"] or (len(body) == 1 and "is_active" in body):
                    is_active = 1 if body.get("is_active") in (True, 1, "1", "true") else 0
                    cur = conn.cursor()
                    cur.execute("UPDATE rules SET is_active = ? WHERE id = ?", (is_active, rule_id))
                    conn.commit()
                    logger.info("Kategorieregel ID %d Aktiv-Status geändert: %s", rule_id, "aktiv" if is_active else "inaktiv")
                    return self.send_json({"message": "Status aktualisiert", "is_active": is_active})

                target_amount = float(body.get("target_amount")) if body.get("target_amount") is not None and body.get("target_amount") != "" else None
                min_amount = float(body.get("min_amount")) if body.get("min_amount") is not None and body.get("min_amount") != "" else None
                max_amount = float(body.get("max_amount")) if body.get("max_amount") is not None and body.get("max_amount") != "" else None

                is_transfer = 1 if body.get("is_transfer") in (True, 1, "1", "true") else 0
                transfer_account_id = body.get("transfer_account_id")
                create_counterpart = 1 if body.get("create_counterpart") in (True, 1, "1", "true") else 0

                if is_transfer:
                    if transfer_account_id in ("", "none", "null", None):
                        return self.send_error_json("Bei einer Umbuchung muss ein Gegenkonto angegeben werden")
                    transfer_account_id = int(transfer_account_id)
                else:
                    transfer_account_id = None
                    create_counterpart = 0

                is_active = 1 if body.get("is_active", True) in (True, 1, "1", "true") else 0

                cur = conn.cursor()
                cur.execute("""
                    UPDATE rules
                    SET name = ?, match_field = ?, match_type = ?, match_pattern = ?, payee_pattern = ?, purpose_pattern = ?, category_id = ?, is_transfer = ?, transfer_account_id = ?, create_counterpart = ?, is_active = ?, labels_json = ?, priority = ?, target_amount = ?, amount_mode = ?, min_amount = ?, max_amount = ?, day_of_month = ?, day_tolerance = ?
                    WHERE id = ?
                """, (
                    body.get("name"),
                    body.get("match_field"),
                    body.get("match_type"),
                    body.get("match_pattern", ""),
                    body.get("payee_pattern", ""),
                    body.get("purpose_pattern", ""),
                    body.get("category_id") or None,
                    is_transfer,
                    transfer_account_id,
                    create_counterpart,
                    is_active,
                    json.dumps(body.get("labels", [])),
                    int(body.get("priority", 0)),
                    target_amount,
                    body.get("amount_mode", "exact"),
                    min_amount,
                    max_amount,
                    int(body.get("day_of_month")) if body.get("day_of_month") else None,
                    int(body.get("day_tolerance")) if body.get("day_tolerance") else 0,
                    rule_id
                ))
                conn.commit()
                logger.info("Kategorieregel ID %d aktualisiert", rule_id)
                return self.send_json({"message": "Regel aktualisiert"})

            # Update Recurring Rule: /api/recurring-rules/<id>
            if path.startswith("/api/recurring-rules/"):
                rule_id = int(path.split("/")[-1])
                target_amount = float(body.get("target_amount")) if body.get("target_amount") is not None and body.get("target_amount") != "" else None

                cur = conn.cursor()
                cur.execute("""
                    UPDATE recurring_rules
                    SET name = ?, match_field = ?, match_type = ?, match_pattern = ?, payee_pattern = ?, purpose_pattern = ?, target_amount = ?, amount_mode = ?, day_of_month = ?, day_tolerance = ?, recurrence_interval = ?, category_id = ?
                    WHERE id = ?
                """, (
                    body.get("name"),
                    body.get("match_field"),
                    body.get("match_type"),
                    body.get("match_pattern", ""),
                    body.get("payee_pattern", ""),
                    body.get("purpose_pattern", ""),
                    target_amount,
                    body.get("amount_mode", "exact"),
                    int(body.get("day_of_month")) if body.get("day_of_month") else None,
                    int(body.get("day_tolerance")) if body.get("day_tolerance") else 3,
                    body.get("recurrence_interval", "monthly"),
                    body.get("category_id") or None,
                    rule_id
                ))
                conn.commit()
                return self.send_json({"message": "Regelmäßige Regel aktualisiert"})

            # Payees PUT API
            if path.startswith("/api/payees/"):
                payee_id = int(path.split("/")[-1])
                name = (body.get("name") or "").strip()
                pattern = (body.get("pattern") or "").strip()
                default_category_id = body.get("default_category_id")
                if default_category_id in ("", "none", "null", None):
                    default_category_id = None
                else:
                    default_category_id = int(default_category_id)
                order_url_template = (body.get("order_url_template") or "").strip()
                order_id_regex = (body.get("order_id_regex") or "").strip()

                if not name:
                    return self.send_error_json("Name ist erforderlich")
                if not pattern:
                    return self.send_error_json("Muster/Pattern ist erforderlich")

                cur = conn.cursor()
                cur.execute("""
                    UPDATE payees
                    SET name = ?, pattern = ?, default_category_id = ?, order_url_template = ?, order_id_regex = ?
                    WHERE id = ?
                """, (name, pattern, default_category_id, order_url_template, order_id_regex, payee_id))
                conn.commit()
                return self.send_json({"message": "Zahlungsempfänger aktualisiert"})

            # Amortization Plans PUT API
            if path.startswith("/api/amortization-plans/"):
                parts = path.strip("/").split("/")
                if len(parts) == 3 and parts[2].isdigit():
                    plan_id = int(parts[2])
                    from .amortization import update_plan
                    if update_plan(conn, plan_id, body):
                        return self.send_json({"message": "Tilgungsplan aktualisiert"})
                    return self.send_error_json("Tilgungsplan nicht gefunden", 404)
                elif len(parts) == 5 and parts[2].isdigit() and parts[4].isdigit() and parts[3] == "installments":
                    plan_id = int(parts[2])
                    inst_id = int(parts[4])
                    from .amortization import update_installment
                    if update_installment(conn, plan_id, inst_id, body):
                        return self.send_json({"message": "Rate aktualisiert"})
                    return self.send_error_json("Rate nicht gefunden", 404)

            self.send_error_json("Endpunkt nicht gefunden", 404)
        except Exception as e:
            traceback.print_exc()
            return self.send_error_json(f"Interner Serverfehler: {str(e)}", 500)
        finally:
            try:
                persist_user_db(user["id"], user["key"])
            except Exception as pe:
                logger.error("Fehler bei persist_user_db in do_PUT: %s", pe)

    # =========================================================================
    # DELETE Requests
    # =========================================================================
    def do_DELETE(self):
        if not self.check_auth():
            return
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        user = self.get_current_user()
        if not user:
            return self.send_error_json("Authentifizierung erforderlich", 401)

        # Admin User Deletion: /api/admin/users/<id>
        if path.startswith("/api/admin/users/"):
            if user["role"] != "admin":
                return self.send_error_json("Zugriff verweigert: Nur für Administratoren", 403)
            target_user_id = path.split("/")[-1]
            ok, msg = delete_user(target_user_id)
            if not ok:
                return self.send_error_json(msg, 400)
            return self.send_json({"message": msg})

        try:
            conn = get_user_db_connection(user["id"], user["key"])
        except Exception as e:
            logger.error("Fehler beim Öffnen der Benutzerdatenbank: %s", e)
            return self.send_error_json(f"Datenbankfehler: {e}", 500)

        try:
            if path == "/api/logs":
                clear_logs()
                return self.send_json({"message": "Logs erfolgreich gelöscht", "success": True})

            if path.startswith("/api/transactions/"):
                tx_id = int(path.split("/")[-1])
                cur = conn.cursor()
                cur.execute("SELECT split_parent_id FROM transactions WHERE id = ?", (tx_id,))
                row = cur.fetchone()
                split_p_id = row["split_parent_id"] if row else None

                conn.execute("UPDATE transactions SET transfer_tx_id = NULL WHERE transfer_tx_id = ?", (tx_id,))
                conn.execute("DELETE FROM transactions WHERE id = ?", (tx_id,))

                # If all split parts for this split_parent_id are deleted, clean up split_originals too
                if split_p_id:
                    cur.execute("SELECT COUNT(*) FROM transactions WHERE split_parent_id = ?", (split_p_id,))
                    remaining_count = cur.fetchone()[0]
                    if remaining_count == 0:
                        conn.execute("DELETE FROM split_originals WHERE id = ?", (split_p_id,))

                conn.commit()
                logger.info("Buchung ID %d gelöscht", tx_id)
                return self.send_json({"message": "Buchung gelöscht"})

            if path.startswith("/api/accounts/"):
                acc_id = int(path.split("/")[-1])
                conn.execute("DELETE FROM accounts WHERE id = ?", (acc_id,))
                conn.commit()
                logger.info("Konto ID %d gelöscht", acc_id)
                return self.send_json({"message": "Konto gelöscht"})

            if path.startswith("/api/categories/"):
                cat_id = int(path.split("/")[-1])
                conn.execute("""
                    UPDATE transactions 
                    SET category_id = NULL 
                    WHERE category_id = ? OR category_id IN (SELECT id FROM categories WHERE parent_id = ?)
                """, (cat_id, cat_id))
                conn.execute("""
                    UPDATE rules 
                    SET category_id = NULL 
                    WHERE category_id = ? OR category_id IN (SELECT id FROM categories WHERE parent_id = ?)
                """, (cat_id, cat_id))
                conn.execute("DELETE FROM categories WHERE parent_id = ?", (cat_id,))
                conn.execute("DELETE FROM categories WHERE id = ?", (cat_id,))
                conn.commit()
                return self.send_json({"message": "Kategorie gelöscht"})

            if path.startswith("/api/labels/"):
                lbl_id = int(path.split("/")[-1])
                conn.execute("DELETE FROM labels WHERE id = ?", (lbl_id,))
                conn.commit()
                return self.send_json({"message": "Label gelöscht"})

            if path.startswith("/api/budgets/"):
                bud_id = int(path.split("/")[-1])
                conn.execute("DELETE FROM budgets WHERE id = ? OR category_id = ?", (bud_id, bud_id))
                conn.commit()
                return self.send_json({"message": "Budget gelöscht"})

            if path.startswith("/api/rules/"):
                rule_id = int(path.split("/")[-1])
                conn.execute("DELETE FROM rules WHERE id = ?", (rule_id,))
                conn.commit()
                logger.info("Regel ID %d gelöscht", rule_id)
                return self.send_json({"message": "Regel gelöscht"})

            if path.startswith("/api/recurring-rules/"):
                rule_id = int(path.split("/")[-1])
                conn.execute("DELETE FROM recurring_rules WHERE id = ?", (rule_id,))
                conn.commit()
                return self.send_json({"message": "Regelmäßige Regel gelöscht"})

            if path.startswith("/api/payees/"):
                payee_id = int(path.split("/")[-1])
                conn.execute("DELETE FROM payees WHERE id = ?", (payee_id,))
                conn.commit()
                return self.send_json({"message": "Zahlungsempfänger gelöscht"})

            if path.startswith("/api/amortization-plans/"):
                parts = path.strip("/").split("/")
                if len(parts) == 3 and parts[2].isdigit():
                    plan_id = int(parts[2])
                    from .amortization import delete_plan
                    if delete_plan(conn, plan_id):
                        return self.send_json({"message": "Tilgungsplan gelöscht"})
                    return self.send_error_json("Tilgungsplan nicht gefunden", 404)

            if path.startswith("/api/filters/"):
                filter_id = int(path.split("/")[-1])
                conn.execute("DELETE FROM saved_filters WHERE id = ?", (filter_id,))
                conn.commit()
                return self.send_json({"message": "Filter gelöscht"})

            if path.startswith("/api/report-presets/"):
                preset_id = int(path.split("/")[-1])
                conn.execute("DELETE FROM report_presets WHERE id = ?", (preset_id,))
                conn.commit()
                return self.send_json({"message": "Berichts-Preset gelöscht"})

            self.send_error_json("Endpunkt nicht gefunden", 404)
        except Exception as e:
            traceback.print_exc()
            return self.send_error_json(f"Interner Serverfehler: {str(e)}", 500)
        finally:
            try:
                persist_user_db(user["id"], user["key"])
            except Exception as pe:
                logger.error("Fehler bei persist_user_db in do_DELETE: %s", pe)

def run_server(port=8080, host="0.0.0.0"):
    init_users_db()
    if count_users() == 0:
        migrate_existing_database_to_first_admin("admin", "admin123")
    init_db()
    server_address = (host, port)
    httpd = ThreadingHTTPServer(server_address, FinanceAPIHandler)
    
    auth_info = "Multi-User AES-GCM Verschlüsselung aktiv"

    print(f"===========================================================")
    print(f" VauKash läuft auf http://localhost:{port}")
    print(f" Multi-User-Datenbanken: data/users/*.db.enc")
    print(f" Sicherheit/Auth: {auth_info}")
    print(f"===========================================================")
    logger.info("VauKash Server gestartet auf http://%s:%d (%s)", host, port, auth_info)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nVauKash wird beendet...")
        logger.info("VauKash Server wird ordnungsgemäß beendet...")
        httpd.server_close()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8080))
    run_server(port=port)
