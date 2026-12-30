"""
Amortization / Repayment Plan (Tilgungsplan) business logic layer.
Handles calculation of installments (interest & principal), date incrementing,
CRUD operations, and linking with actual transactions.
"""

import calendar
import re
from datetime import datetime, timedelta

def add_months(source_date, months):
    """
    Safely adds a number of months to a date object, preserving the day of month where possible
    or snapping to the end of month if necessary (e.g. Jan 31 -> Feb 28/29).
    """
    month = source_date.month - 1 + months
    year = source_date.year + month // 12
    month = month % 12 + 1
    day = min(source_date.day, calendar.monthrange(year, month)[1])
    return datetime(year, month, day)

def add_period(start_dt, index, frequency='monthly'):
    """
    Calculates the due date for the i-th installment based on frequency.
    index is 0-based offset from start_dt.
    """
    if index == 0:
        return start_dt
    
    if frequency == 'weekly':
        return start_dt + timedelta(weeks=index)
    elif frequency == 'quarterly':
        return add_months(start_dt, index * 3)
    elif frequency == 'yearly':
        return add_months(start_dt, index * 12)
    else: # 'monthly'
        return add_months(start_dt, index)

def calculate_installments(total_amount, interest_rate, num_installments=None, start_date_str=None, frequency='monthly', interest_type='monthly', target_monthly_rate=None):
    """
    Calculates a list of installment objects with principal, interest, total amount, and due date.
    Supports 0% financing as well as fixed annual interest rate (% p.a.),
    with either monthly compounding ('monthly') or annual interest calculated at year-end ('yearly').
    Can calculate based on number of installments OR a target monthly rate.
    """
    total_amount = float(total_amount)
    interest_rate = float(interest_rate or 0.0)
    interest_type = str(interest_type or 'monthly').lower()

    if target_monthly_rate is not None and float(target_monthly_rate) > 0:
        target_monthly_rate = float(target_monthly_rate)
    else:
        target_monthly_rate = None

    try:
        start_dt = datetime.strptime(start_date_str[:10], "%Y-%m-%d")
    except Exception:
        start_dt = datetime.today()

    freq_periods = 12
    if frequency == 'weekly': freq_periods = 52
    elif frequency == 'quarterly': freq_periods = 4
    elif frequency == 'yearly': freq_periods = 1

    period_rate = (interest_rate / 100.0) / freq_periods if interest_rate > 0 else 0.0

    # Determine num_installments if calculated from target_monthly_rate
    if num_installments is None or int(num_installments) <= 0:
        if target_monthly_rate is None or target_monthly_rate <= 0:
            num_installments = 12
        else:
            sim_balance = total_amount
            sim_count = 0
            while sim_balance > 0.001 and sim_count < 1200:
                sim_count += 1
                sim_due = add_period(start_dt, sim_count - 1, frequency)
                
                if interest_type == 'monthly' and interest_rate > 0:
                    cur_int = sim_balance * period_rate
                    p_avail = target_monthly_rate - cur_int
                    if p_avail <= 0:
                        raise ValueError("Die Wunschrate ist zu niedrig, um die anfallenden Zinsen zu decken.")
                else:
                    p_avail = target_monthly_rate

                if p_avail >= sim_balance:
                    sim_balance = 0.0
                else:
                    sim_balance -= p_avail

            num_installments = max(1, sim_count)
    else:
        num_installments = int(num_installments)

    installments = []
    current_balance = total_amount

    # Generation of installments schedule
    if interest_rate <= 0:
        base_principal = round(total_amount / num_installments, 2) if target_monthly_rate is None else target_monthly_rate
        accumulated_principal = 0.0
        
        for i in range(1, num_installments + 1):
            due_dt = add_period(start_dt, i - 1, frequency)
            due_date_str = due_dt.strftime("%Y-%m-%d")
            
            if i < num_installments:
                principal = min(current_balance, base_principal)
                accumulated_principal += principal
                current_balance = max(0.0, round(total_amount - accumulated_principal, 2))
            else:
                principal = current_balance
                current_balance = 0.0
            
            interest = 0.0
            amount = round(principal + interest, 2)
            
            installments.append({
                "installment_number": i,
                "due_date": due_date_str,
                "amount": amount,
                "principal_amount": principal,
                "interest_amount": interest,
                "remaining_balance": current_balance
            })
    elif interest_type == 'yearly':
        if target_monthly_rate is not None and target_monthly_rate > 0:
            base_principal = target_monthly_rate
        else:
            base_principal = round(total_amount / num_installments, 2)

        inst_counter = 1
        for p_idx in range(1, num_installments + 1):
            due_dt = add_period(start_dt, p_idx - 1, frequency)
            due_date_str = due_dt.strftime("%Y-%m-%d")

            if p_idx < num_installments:
                principal = round(min(current_balance, base_principal), 2)
                current_balance = max(0.0, round(current_balance - principal, 2))
            else:
                principal = current_balance
                current_balance = 0.0

            # 1. Regular principal installment
            installments.append({
                "installment_number": inst_counter,
                "due_date": due_date_str,
                "amount": principal,
                "principal_amount": principal,
                "interest_amount": 0.0,
                "remaining_balance": current_balance
            })
            inst_counter += 1

            # 2. Separate December / Year-end interest installment if interest is due
            if (due_dt.month == 12 or frequency == 'yearly') and interest_rate > 0:
                interest = round(current_balance * (interest_rate / 100.0), 2)
                if interest > 0:
                    installments.append({
                        "installment_number": inst_counter,
                        "due_date": due_date_str,
                        "amount": interest,
                        "principal_amount": 0.0,
                        "interest_amount": interest,
                        "remaining_balance": current_balance
                    })
                    inst_counter += 1
    else:
        if target_monthly_rate is not None and target_monthly_rate > 0:
            annuity = target_monthly_rate
        else:
            if period_rate > 0:
                factor = (1 + period_rate) ** num_installments
                annuity = total_amount * (period_rate * factor) / (factor - 1)
            else:
                annuity = total_amount / num_installments
            annuity = round(annuity, 2)

        accumulated_principal = 0.0

        for i in range(1, num_installments + 1):
            due_dt = add_period(start_dt, i - 1, frequency)
            due_date_str = due_dt.strftime("%Y-%m-%d")

            interest = round(current_balance * period_rate, 2)
            
            if i < num_installments:
                principal = round(annuity - interest, 2)
                if principal > current_balance:
                    principal = current_balance
                if principal < 0:
                    principal = 0.0
                accumulated_principal += principal
                current_balance = max(0.0, round(current_balance - principal, 2))
            else:
                principal = current_balance
                accumulated_principal += principal
                current_balance = 0.0

            amount = round(principal + interest, 2)

            installments.append({
                "installment_number": i,
                "due_date": due_date_str,
                "amount": amount,
                "principal_amount": principal,
                "interest_amount": interest,
                "remaining_balance": current_balance
            })

    return installments


def get_all_plans(conn):
    """
    Returns summary list of all amortization plans with aggregated stats.
    """
    cur = conn.cursor()
    cur.execute("""
        SELECT 
            p.*,
            c.name as category_name, c.color as category_color, c.icon as category_icon,
            a.name as account_name, a.color as account_color,
            (SELECT COUNT(*) FROM amortization_installments WHERE plan_id = p.id) as total_installments,
            (SELECT COUNT(*) FROM amortization_installments WHERE plan_id = p.id AND status = 'paid') as paid_installments,
            (SELECT COALESCE(SUM(amount), 0.0) FROM amortization_installments WHERE plan_id = p.id AND status = 'paid') as paid_amount,
            (SELECT COALESCE(SUM(principal_amount), 0.0) FROM amortization_installments WHERE plan_id = p.id AND status = 'paid') as paid_principal,
            (SELECT COALESCE(SUM(interest_amount), 0.0) FROM amortization_installments WHERE plan_id = p.id AND status = 'paid') as paid_interest,
            (SELECT COALESCE(SUM(interest_amount), 0.0) FROM amortization_installments WHERE plan_id = p.id) as total_interest,
            (SELECT MIN(due_date) FROM amortization_installments WHERE plan_id = p.id AND status = 'pending') as next_due_date,
            (SELECT MAX(due_date) FROM amortization_installments WHERE plan_id = p.id) as end_date
        FROM amortization_plans p
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN accounts a ON p.account_id = a.id
        ORDER BY p.created_at DESC, p.id DESC
    """)
    rows = cur.fetchall()

    cur.execute("""
        SELECT plan_id, installment_number, due_date, amount, principal_amount, interest_amount, status
        FROM amortization_installments
        ORDER BY due_date ASC
    """)
    inst_by_plan = {}
    for r in cur.fetchall():
        pid = r['plan_id']
        if pid not in inst_by_plan: inst_by_plan[pid] = []
        inst_by_plan[pid].append(dict(r))

    plans = []
    today_str = datetime.today().strftime("%Y-%m-%d")

    for r in rows:
        d = dict(r)
        total_amt = float(d["total_amount"])
        total_interest = float(d["total_interest"])
        total_cost = total_amt + total_interest
        paid_amt = float(d["paid_amount"])
        
        open_amt = max(0.0, round(total_amt - float(d["paid_principal"]), 2))
        open_total_rate_amt = max(0.0, round(total_cost - paid_amt, 2))
        
        total_inst = int(d["total_installments"])
        paid_inst = int(d["paid_installments"])
        remaining_inst = total_inst - paid_inst

        paid_principal = float(d["paid_principal"])
        pct = round((paid_principal / total_amt * 100), 1) if total_amt > 0 else 0.0
        if paid_inst == total_inst and total_inst > 0:
            pct = 100.0

        d["total_cost"] = round(total_cost, 2)
        d["paid_principal"] = round(paid_principal, 2)
        d["paid_interest"] = round(float(d["paid_interest"]), 2)
        d["paid_amount"] = round(paid_amt, 2)
        d["open_amount"] = round(open_amt, 2)
        d["open_total_rate_amount"] = round(open_total_rate_amt, 2)
        d["remaining_installments"] = remaining_inst
        d["progress_percentage"] = pct
        d["is_completed"] = bool(total_inst > 0 and paid_inst == total_inst)
        d["installments"] = inst_by_plan.get(d["id"], [])
        
        plans.append(d)

    return plans


def get_plan_details(conn, plan_id):
    """
    Returns a single amortization plan with its complete schedule of installments and linked transaction info.
    """
    cur = conn.cursor()
    cur.execute("""
        SELECT 
            p.*,
            c.name as category_name, c.color as category_color, c.icon as category_icon,
            a.name as account_name, a.color as account_color
        FROM amortization_plans p
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN accounts a ON p.account_id = a.id
        WHERE p.id = ?
    """, (plan_id,))
    row = cur.fetchone()
    if not row:
        return None

    plan = dict(row)

    cur.execute("""
        SELECT 
            i.*,
            t.date as tx_date, t.amount as tx_amount, t.payee as tx_payee, t.purpose as tx_purpose,
            ta.name as tx_account_name, ta.color as tx_account_color
        FROM amortization_installments i
        LEFT JOIN transactions t ON i.transaction_id = t.id
        LEFT JOIN accounts ta ON t.account_id = ta.id
        WHERE i.plan_id = ?
        ORDER BY i.installment_number ASC
    """, (plan_id,))
    installments = [dict(r) for r in cur.fetchall()]

    total_amt = float(plan["total_amount"])
    paid_principal = sum(float(i["principal_amount"]) for i in installments if i["status"] == "paid")
    paid_interest = sum(float(i["interest_amount"]) for i in installments if i["status"] == "paid")
    paid_total = sum(float(i["amount"]) for i in installments if i["status"] == "paid")
    
    total_interest = sum(float(i["interest_amount"]) for i in installments)
    total_cost = total_amt + total_interest

    open_principal = max(0.0, round(total_amt - paid_principal, 2))
    open_total = max(0.0, round(total_cost - paid_total, 2))

    total_count = len(installments)
    paid_count = sum(1 for i in installments if i["status"] == "paid")
    remaining_count = total_count - paid_count
    
    pct = round((paid_principal / total_amt * 100), 1) if total_amt > 0 else 0.0
    if total_count > 0 and paid_count == total_count:
        pct = 100.0

    plan["total_cost"] = round(total_cost, 2)
    plan["total_interest"] = round(total_interest, 2)
    plan["paid_principal"] = round(paid_principal, 2)
    plan["paid_interest"] = round(paid_interest, 2)
    plan["paid_amount"] = round(paid_total, 2)
    plan["open_amount"] = round(open_principal, 2)
    plan["open_total_rate_amount"] = round(open_total, 2)
    plan["total_installments"] = total_count
    plan["paid_installments"] = paid_count
    plan["remaining_installments"] = remaining_count
    plan["progress_percentage"] = pct
    plan["is_completed"] = bool(total_count > 0 and paid_count == total_count)
    plan["installments"] = installments

    return plan


def create_plan(conn, data):
    """
    Creates a new amortization plan and generates all installments automatically.
    """
    name = str(data.get("name", "")).strip()
    if not name:
        raise ValueError("Name des Tilgungsplans erforderlich")
    
    total_amount = float(data.get("total_amount", 0.0))
    if total_amount <= 0:
        raise ValueError("Gesamtsumme muss größer als 0 sein")

    interest_rate = float(data.get("interest_rate", 0.0))
    interest_type = str(data.get("interest_type", "monthly"))
    start_date = str(data.get("start_date", datetime.today().strftime("%Y-%m-%d")))
    frequency = str(data.get("frequency", "monthly"))
    category_id = data.get("category_id")
    if category_id in ("", None): category_id = None
    account_id = data.get("account_id")
    if account_id in ("", None): account_id = None
    notes = str(data.get("notes", "")).strip()

    monthly_rate = data.get("monthly_rate")
    if monthly_rate not in (None, "") and float(monthly_rate) > 0:
        target_monthly_rate = float(monthly_rate)
        num_installments = None
    else:
        target_monthly_rate = None
        num_installments = int(data.get("num_installments", 1))
        if num_installments <= 0:
            raise ValueError("Anzahl der Tilgungen muss mindestens 1 betragen")

    calculated = calculate_installments(total_amount, interest_rate, num_installments, start_date, frequency, interest_type, target_monthly_rate)
    actual_num_installments = len(calculated)

    cur = conn.cursor()
    cur.execute("""
        INSERT INTO amortization_plans (name, total_amount, interest_rate, interest_type, num_installments, start_date, frequency, category_id, account_id, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (name, total_amount, interest_rate, interest_type, actual_num_installments, start_date, frequency, category_id, account_id, notes))
    plan_id = cur.lastrowid

    inst_rows = []
    for item in calculated:
        inst_rows.append((
            plan_id,
            item["installment_number"],
            item["due_date"],
            item["amount"],
            item["principal_amount"],
            item["interest_amount"],
            item["remaining_balance"],
            'pending',
            ''
        ))

    cur.executemany("""
        INSERT INTO amortization_installments 
        (plan_id, installment_number, due_date, amount, principal_amount, interest_amount, remaining_balance, status, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, inst_rows)

    conn.commit()
    return plan_id


def update_plan(conn, plan_id, data):
    """
    Updates metadata of an existing amortization plan.
    If regenerate=True is requested, recalculates installments.
    """
    cur = conn.cursor()
    cur.execute("SELECT * FROM amortization_plans WHERE id = ?", (plan_id,))
    row = cur.fetchone()
    if not row:
        return False

    name = str(data.get("name", row["name"])).strip()
    notes = str(data.get("notes", row["notes"] or "")).strip()
    category_id = data.get("category_id", row["category_id"])
    if category_id in ("", None): category_id = None
    account_id = data.get("account_id", row["account_id"])
    if account_id in ("", None): account_id = None

    regenerate = bool(data.get("regenerate", False))
    if any(k in data for k in ("total_amount", "num_installments", "monthly_rate", "interest_rate", "interest_type", "start_date", "frequency")):
        regenerate = True
    if regenerate:
        total_amount = float(data.get("total_amount", row["total_amount"]))
        interest_rate = float(data.get("interest_rate", row["interest_rate"]))
        row_dict = dict(row)
        interest_type = str(data.get("interest_type", row_dict.get("interest_type", "monthly")))
        start_date = str(data.get("start_date", row["start_date"]))
        frequency = str(data.get("frequency", row["frequency"]))

        monthly_rate = data.get("monthly_rate")
        if monthly_rate not in (None, "") and float(monthly_rate) > 0:
            target_monthly_rate = float(monthly_rate)
            num_installments = None
        else:
            target_monthly_rate = None
            num_installments = int(data.get("num_installments", row["num_installments"]))

        cur.execute("SELECT COUNT(*) FROM amortization_installments WHERE plan_id = ? AND status = 'paid'", (plan_id,))
        paid_count = cur.fetchone()[0]

        if paid_count > 0 and target_monthly_rate is None:
            cur.execute("SELECT principal_amount FROM amortization_installments WHERE plan_id = ? AND status = 'paid' ORDER BY installment_number ASC LIMIT 1", (plan_id,))
            p_row = cur.fetchone()
            if p_row and p_row[0] and p_row[0] > 0:
                target_monthly_rate = float(p_row[0])
                if "num_installments" not in data:
                    num_installments = None

        cur.execute("DELETE FROM amortization_installments WHERE plan_id = ? AND status = 'pending'", (plan_id,))

        calculated = calculate_installments(total_amount, interest_rate, num_installments, start_date, frequency, interest_type, target_monthly_rate)
        actual_num_installments = len(calculated)

        cur.execute("""
            UPDATE amortization_plans 
            SET name=?, total_amount=?, interest_rate=?, interest_type=?, num_installments=?, start_date=?, frequency=?, category_id=?, account_id=?, notes=?
            WHERE id=?
        """, (name, total_amount, interest_rate, interest_type, actual_num_installments, start_date, frequency, category_id, account_id, notes, plan_id))

        if paid_count == 0:
            inst_rows = [(
                plan_id, item["installment_number"], item["due_date"], item["amount"],
                item["principal_amount"], item["interest_amount"], item["remaining_balance"], 'pending', ''
            ) for item in calculated]
            cur.executemany("""
                INSERT INTO amortization_installments 
                (plan_id, installment_number, due_date, amount, principal_amount, interest_amount, remaining_balance, status, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, inst_rows)
        else:
            cur.execute("SELECT installment_number FROM amortization_installments WHERE plan_id = ? AND status = 'paid'", (plan_id,))
            paid_numbers = set(r[0] for r in cur.fetchall())

            pending_rows = [(
                plan_id, item["installment_number"], item["due_date"], item["amount"],
                item["principal_amount"], item["interest_amount"], item["remaining_balance"], 'pending', ''
            ) for item in calculated if item["installment_number"] not in paid_numbers]

            cur.executemany("""
                INSERT INTO amortization_installments 
                (plan_id, installment_number, due_date, amount, principal_amount, interest_amount, remaining_balance, status, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, pending_rows)
    else:
        cur.execute("""
            UPDATE amortization_plans
            SET name=?, category_id=?, account_id=?, notes=?
            WHERE id=?
        """, (name, category_id, account_id, notes, plan_id))

    conn.commit()
    return True


def recalculate_plan_installments(conn, plan_id):
    """
    Recalculates pending installments for a plan without modifying paid installments.
    Uses the remaining balance after paid installments to generate future interest and principal payments.
    """
    cur = conn.cursor()
    cur.execute("SELECT * FROM amortization_plans WHERE id = ?", (plan_id,))
    plan = cur.fetchone()
    if not plan:
        return False, "Tilgungsplan nicht gefunden"

    plan = dict(plan)
    total_amount = float(plan.get("total_amount") or 0.0)
    interest_rate = float(plan.get("interest_rate") or 0.0)
    interest_type = plan.get("interest_type") or "monthly"
    frequency = plan.get("frequency") or "monthly"
    start_date = plan.get("start_date")

    cur.execute("""
        SELECT * FROM amortization_installments
        WHERE plan_id = ?
        ORDER BY installment_number ASC
    """, (plan_id,))
    all_installments = [dict(r) for r in cur.fetchall()]

    paid_installments = [r for r in all_installments if r.get("status") == "paid"]
    paid_count = len(paid_installments)
    paid_principal = sum(float(r.get("principal_amount") or 0.0) for r in paid_installments)
    remaining_balance = max(0.0, round(total_amount - paid_principal, 2))

    # Delete all pending installments
    cur.execute("DELETE FROM amortization_installments WHERE plan_id = ? AND status = 'pending'", (plan_id,))

    # If remaining balance is already 0, nothing to calculate
    if remaining_balance <= 0.001:
        cur.execute("UPDATE amortization_plans SET num_installments = ? WHERE id = ?", (paid_count, plan_id))
        conn.commit()
        return True, "Alle Raten bereits bezahlt. Plan aktualisiert."

    # Determine base installment parameters
    last_paid_num = max([r["installment_number"] for r in paid_installments], default=0)
    start_num = last_paid_num + 1

    paid_principals = [float(r.get("principal_amount") or 0.0) for r in paid_installments if float(r.get("principal_amount") or 0.0) > 0]
    if paid_principals:
        base_principal = paid_principals[0]
    else:
        remaining_count = max(1, int(plan.get("num_installments") or 12) - paid_count)
        base_principal = round(remaining_balance / remaining_count, 2)

    try:
        start_dt = datetime.strptime(start_date[:10], "%Y-%m-%d")
    except Exception:
        start_dt = datetime.today()

    freq_periods = 12 if frequency == 'monthly' else (4 if frequency == 'quarterly' else (2 if frequency == 'semi-annually' else 1))
    period_rate = (interest_rate / 100.0) / freq_periods if interest_rate > 0 else 0.0

    curr_bal = remaining_balance
    new_pending = []
    i = start_num
    max_installments = 1200

    if interest_type == 'monthly':
        if interest_rate > 0:
            target_rate = round(base_principal + (remaining_balance * period_rate), 2)
            while curr_bal > 0.001 and i <= max_installments:
                due_dt = add_period(start_dt, i - 1, frequency)
                interest = round(curr_bal * period_rate, 2)
                p_avail = round(target_rate - interest, 2)
                if p_avail <= 0:
                    p_avail = round(base_principal, 2)
                principal = round(min(curr_bal, p_avail), 2)
                curr_bal = max(0.0, round(curr_bal - principal, 2))
                amount = round(principal + interest, 2)
                new_pending.append((plan_id, i, due_dt.strftime("%Y-%m-%d"), amount, principal, interest, curr_bal, 'pending', ''))
                i += 1
        else:
            while curr_bal > 0.001 and i <= max_installments:
                due_dt = add_period(start_dt, i - 1, frequency)
                principal = round(min(curr_bal, base_principal), 2)
                curr_bal = max(0.0, round(curr_bal - principal, 2))
                amount = principal
                new_pending.append((plan_id, i, due_dt.strftime("%Y-%m-%d"), amount, principal, 0.0, curr_bal, 'pending', ''))
                i += 1
    elif interest_type == 'yearly':
        p_idx = 0
        while curr_bal > 0.001 and i <= max_installments:
            due_dt = add_period(start_dt, (start_num - 1) + p_idx, frequency)
            principal = round(min(curr_bal, base_principal), 2)
            curr_bal = max(0.0, round(curr_bal - principal, 2))

            # 1. Regular principal installment
            new_pending.append((plan_id, i, due_dt.strftime("%Y-%m-%d"), principal, principal, 0.0, curr_bal, 'pending', ''))
            i += 1

            # 2. Separate December / Year-end interest installment if interest is due
            if (due_dt.month == 12 or frequency == 'yearly') and interest_rate > 0:
                interest = round(curr_bal * (interest_rate / 100.0), 2)
                if interest > 0:
                    new_pending.append((plan_id, i, due_dt.strftime("%Y-%m-%d"), interest, 0.0, interest, curr_bal, 'pending', ''))
                    i += 1

            p_idx += 1

    if new_pending:
        cur.executemany("""
            INSERT INTO amortization_installments
            (plan_id, installment_number, due_date, amount, principal_amount, interest_amount, remaining_balance, status, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, new_pending)

    total_installments = paid_count + len(new_pending)
    cur.execute("UPDATE amortization_plans SET num_installments = ? WHERE id = ?", (total_installments, plan_id))

    conn.commit()
    return True, f"{len(new_pending)} ausstehende Raten erfolgreich neu berechnet."


def delete_plan(conn, plan_id):
    """
    Deletes plan and associated installments.
    """
    cur = conn.cursor()
    cur.execute("DELETE FROM amortization_plans WHERE id = ?", (plan_id,))
    conn.commit()
    return cur.rowcount > 0


def update_installment(conn, plan_id, installment_id, data):
    """
    Updates parameters for a single installment (due_date, amount, principal, interest, notes, status).
    """
    cur = conn.cursor()
    cur.execute("SELECT * FROM amortization_installments WHERE id = ? AND plan_id = ?", (installment_id, plan_id))
    row = cur.fetchone()
    if not row:
        return False

    due_date = str(data.get("due_date", row["due_date"]))
    amount = float(data.get("amount", row["amount"]))
    principal_amount = float(data.get("principal_amount", row["principal_amount"]))
    interest_amount = float(data.get("interest_amount", row["interest_amount"]))
    notes = str(data.get("notes", row["notes"] or ""))
    status = str(data.get("status", row["status"]))
    transaction_id = data.get("transaction_id", row["transaction_id"])
    if transaction_id in ("", None): transaction_id = None

    cur.execute("""
        UPDATE amortization_installments
        SET due_date=?, amount=?, principal_amount=?, interest_amount=?, notes=?, status=?, transaction_id=?
        WHERE id=? AND plan_id=?
    """, (due_date, amount, principal_amount, interest_amount, notes, status, transaction_id, installment_id, plan_id))
    
    conn.commit()
    return True


def link_transaction_to_installment(conn, plan_id, installment_id, transaction_id):
    """
    Links or unlinks a transaction to/from an installment.
    """
    cur = conn.cursor()
    cur.execute("SELECT * FROM amortization_installments WHERE id = ? AND plan_id = ?", (installment_id, plan_id))
    inst = cur.fetchone()
    if not inst:
        return False, "Rate nicht gefunden"

    if transaction_id:
        cur.execute("SELECT id FROM transactions WHERE id = ?", (transaction_id,))
        if not cur.fetchone():
            return False, "Buchung nicht gefunden"
        # Clear any existing installment link for this transaction
        cur.execute("UPDATE amortization_installments SET transaction_id = NULL, status = 'pending' WHERE transaction_id = ?", (transaction_id,))
        status = 'paid'
    else:
        transaction_id = None
        status = 'pending'

    cur.execute("""
        UPDATE amortization_installments
        SET transaction_id = ?, status = ?
        WHERE id = ? AND plan_id = ?
    """, (transaction_id, status, installment_id, plan_id))
    conn.commit()
    return True, "Rate erfolgreich verknüpft"


def create_transaction_for_installment(conn, plan_id, installment_id, account_id=None, category_id=None):
    """
    Creates a new transaction in the database corresponding to an installment,
    and links it to the installment.
    """
    cur = conn.cursor()
    cur.execute("SELECT * FROM amortization_plans WHERE id = ?", (plan_id,))
    plan_row = cur.fetchone()
    if not plan_row:
        return False, "Tilgungsplan nicht gefunden"
    plan = dict(plan_row)

    cur.execute("SELECT * FROM amortization_installments WHERE id = ? AND plan_id = ?", (installment_id, plan_id))
    inst_row = cur.fetchone()
    if not inst_row:
        return False, "Rate nicht gefunden"
    inst = dict(inst_row)

    # Pick account_id: passed param -> plan's default account -> default checking account
    if not account_id:
        account_id = plan.get("account_id")
    if not account_id:
        cur.execute("SELECT id FROM accounts ORDER BY id ASC LIMIT 1")
        acc = cur.fetchone()
        if acc: account_id = acc[0]
        else: return False, "Kein Konto vorhanden"

    # Pick category_id: passed param -> plan's default category
    if not category_id:
        category_id = plan.get("category_id")

    amount = -abs(float(inst["amount"])) # Expense
    date_str = inst["due_date"]
    payee = f"Tilgung: {plan['name']}"
    purpose = f"Rate {inst['installment_number']}/{plan['num_installments']}"

    from .database import generate_tx_hash
    tx_hash = generate_tx_hash(account_id, date_str, amount, payee, purpose)

    cur.execute("""
        INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_recurring, notes, hash)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
    """, (account_id, date_str, amount, payee, purpose, category_id, f"Automatisch erstellt für Tilgungsrate #{inst['installment_number']}", tx_hash))
    tx_id = cur.lastrowid

    # Auto-apply category rules if category was not set
    if not category_id:
        try:
            from .rule_engine import apply_rules_to_tx
            apply_rules_to_tx(conn, tx_id)
        except Exception:
            pass

    cur.execute("""
        UPDATE amortization_installments
        SET transaction_id = ?, status = 'paid'
        WHERE id = ? AND plan_id = ?
    """, (tx_id, installment_id, plan_id))

    conn.commit()
    return True, {"transaction_id": tx_id, "message": "Buchung erstellt und Rate verknüpft"}


def get_amortization_suggestions_for_transaction(conn, tx_id):
    """
    Finds and ranks candidate amortization installments across all plans for a given transaction.
    Matches by date, amount (with variance/tolerance), text tokens, and account.
    Returns a list of suggestions ordered descending by match score.
    """
    cur = conn.cursor()
    cur.execute("""
        SELECT t.*, a.name as account_name
        FROM transactions t
        JOIN accounts a ON t.account_id = a.id
        WHERE t.id = ?
    """, (tx_id,))
    tx_row = cur.fetchone()
    if not tx_row:
        return None

    if hasattr(tx_row, 'keys'):
        tx = dict(tx_row)
    else:
        tx = dict(zip([col[0] for col in cur.description], tx_row))

    tx_amt = abs(float(tx["amount"]))
    try:
        tx_date = datetime.strptime(str(tx["date"])[:10], "%Y-%m-%d").date()
    except Exception:
        return []

    tx_text = f"{tx.get('payee') or ''} {tx.get('purpose') or ''}".lower()

    cur.execute("""
        SELECT ai.id as installment_id, ai.plan_id, ai.installment_number, ai.due_date,
               ai.amount, ai.principal_amount, ai.interest_amount, ai.status, ai.transaction_id,
               ap.name as plan_name, ap.account_id as plan_account_id, ap.num_installments as total_installments
        FROM amortization_installments ai
        JOIN amortization_plans ap ON ai.plan_id = ap.id
    """)
    installments = cur.fetchall()

    suggestions = []
    for row in installments:
        if hasattr(row, 'keys'):
            inst = dict(row)
        else:
            inst = dict(zip([col[0] for col in cur.description], row))
        inst_amt = float(inst["amount"])
        try:
            inst_date = datetime.strptime(str(inst["due_date"])[:10], "%Y-%m-%d").date()
        except Exception:
            continue

        days_diff = abs((tx_date - inst_date).days)
        amt_diff = abs(tx_amt - inst_amt)
        amt_ratio = (amt_diff / inst_amt) if inst_amt > 0 else 1.0

        is_current = (inst["transaction_id"] == tx_id)
        linked_to_other = (inst["transaction_id"] is not None and not is_current)

        # Quick candidate filter: skip candidates that are too far off unless currently linked
        if not is_current:
            if days_diff > 65:
                continue
            if amt_diff > 5.0 and amt_ratio > 0.25:
                continue

        score = 0
        reasons = []

        # Amount score (up to 50 pts)
        if amt_diff < 0.005:
            score += 50
            reasons.append("Betrag stimmt exakt überein")
        elif amt_diff <= 0.10:
            score += 46
            reasons.append(f"Betrag fast exakt ({amt_diff:.2f} € Differenz)")
        elif amt_diff <= 1.00:
            score += 42
            reasons.append(f"Geringe Betragsdifferenz ({amt_diff:.2f} €)")
        elif amt_ratio <= 0.02:
            score += 32
            reasons.append(f"Betrag weicht um {amt_diff:.2f} € ab ({amt_ratio*100:.1f}%)")
        elif amt_ratio <= 0.05:
            score += 24
            reasons.append(f"Betrag weicht um {amt_diff:.2f} € ab ({amt_ratio*100:.1f}%)")
        elif amt_ratio <= 0.10:
            score += 15
            reasons.append(f"Betrag weicht um {amt_diff:.2f} € ab ({amt_ratio*100:.1f}%)")
        elif amt_ratio <= 0.20:
            score += 5
            reasons.append(f"Betrag weicht um {amt_diff:.2f} € ab ({amt_ratio*100:.1f}%)")

        # Date score (up to 30 pts)
        if days_diff == 0:
            score += 30
            reasons.append("Fälligkeitstag stimmt exakt")
        elif days_diff == 1:
            score += 28
            reasons.append("Fälligkeit weicht nur um 1 Tag ab")
        elif days_diff <= 3:
            score += 25
            reasons.append(f"Fälligkeit weicht um {days_diff} Tage ab (Bankarbeitstage/Wochenende)")
        elif days_diff <= 7:
            score += 20
            reasons.append(f"Fälligkeit weicht um {days_diff} Tage ab")
        elif days_diff <= 14:
            score += 12
            reasons.append(f"Fälligkeit weicht um {days_diff} Tage ab")
        elif days_diff <= 31:
            score += 6
            reasons.append(f"Fälligkeit im selben Monat ({days_diff} Tage Differenz)")
        elif days_diff <= 65:
            score += 2

        # Text matching (up to 15 pts)
        plan_name = inst["plan_name"]
        plan_name_lower = plan_name.lower()
        clean_plan_name = re.sub(r'[^a-zA-Z0-9äöüÄÖÜß]+', ' ', plan_name_lower).strip()
        words = [w for w in clean_plan_name.split() if len(w) >= 3 and w not in ('kredit', 'darlehen', 'rate', 'plan')]
        matched = [w for w in words if w in tx_text]
        if plan_name_lower in tx_text or (words and len(matched) == len(words)):
            score += 15
            reasons.append(f"Plan-Name \"{plan_name}\" stimmt überein")
        elif matched:
            score += 12
            reasons.append(f"Stichwort \"{matched[0]}\" im Buchungstext gefunden")

        # Account matching (up to 5 pts)
        if inst["plan_account_id"] and inst["plan_account_id"] == tx["account_id"]:
            score += 5
            reasons.append("Verrechnungskonto stimmt überein")

        # Status adjustments
        if is_current:
            score += 20
            reasons.append("Aktuell mit dieser Buchung verknüpft")
        elif inst["status"] == "pending" and not inst["transaction_id"]:
            score += 5
            reasons.append("Rate ist noch offen")
        elif linked_to_other:
            score -= 20
            reasons.append(f"Bereits verknüpft mit anderer Buchung #{inst['transaction_id']}")

        score = max(0, min(100, score))
        if score >= 35 or is_current:
            conf = "high" if score >= 80 else ("medium" if score >= 60 else "low")
            suggestions.append({
                "installment_id": inst["installment_id"],
                "plan_id": inst["plan_id"],
                "plan_name": inst["plan_name"],
                "installment_number": inst["installment_number"],
                "total_installments": inst["total_installments"],
                "due_date": inst["due_date"],
                "amount": inst_amt,
                "principal_amount": float(inst["principal_amount"]),
                "interest_amount": float(inst["interest_amount"]),
                "status": inst["status"],
                "transaction_id": inst["transaction_id"],
                "score": score,
                "confidence": conf,
                "days_diff": days_diff,
                "amount_diff": round(amt_diff, 2),
                "reasons": reasons,
                "is_current": is_current,
                "is_linked_to_other": linked_to_other
            })

    suggestions.sort(
        key=lambda s: (1 if s["is_current"] else 0, s["score"], -s["days_diff"], -s["amount_diff"]),
        reverse=True
    )
    return suggestions[:15]


def get_transaction_suggestions_for_installment(conn, plan_id, installment_id):
    """
    Finds and ranks candidate bank transactions for a specific amortization installment.
    Filters out transactions already linked to other amortization installments.
    Matches by amount, date proximity, text tokens (plan name, purpose/payee), and account.
    Returns a list of suggestions ordered descending by match score.
    """
    cur = conn.cursor()
    cur.execute("""
        SELECT ai.id as installment_id, ai.plan_id, ai.installment_number, ai.due_date,
               ai.amount, ai.principal_amount, ai.interest_amount, ai.status, ai.transaction_id,
               ap.name as plan_name, ap.account_id as plan_account_id, ap.num_installments as total_installments
        FROM amortization_installments ai
        JOIN amortization_plans ap ON ai.plan_id = ap.id
        WHERE ai.id = ? AND ai.plan_id = ?
    """, (installment_id, plan_id))
    inst_row = cur.fetchone()
    if not inst_row:
        return None

    if hasattr(inst_row, 'keys'):
        inst = dict(inst_row)
    else:
        inst = dict(zip([col[0] for col in cur.description], inst_row))

    inst_amt = float(inst["amount"])
    try:
        inst_date = datetime.strptime(str(inst["due_date"])[:10], "%Y-%m-%d").date()
    except Exception:
        return []

    plan_name = inst.get("plan_name") or ""
    plan_name_lower = plan_name.lower()
    clean_plan_name = re.sub(r'[^a-zA-Z0-9äöüÄÖÜß]+', ' ', plan_name_lower).strip()
    stopwords = {'kredit', 'darlehen', 'rate', 'raten', 'finanzierung', 'tilgung', 'monatlich', 'plan', 'und', 'der', 'die', 'das', 'fuer', 'für'}
    plan_tokens = [w for w in clean_plan_name.split() if len(w) >= 3 and w not in stopwords]

    # Candidate transactions: exclude any transaction already linked to an installment,
    # except if it is currently linked to THIS installment.
    cur.execute("""
        SELECT t.id, t.date, t.amount, t.payee, t.purpose, t.account_id,
               a.name as account_name, a.color as account_color
        FROM transactions t
        JOIN accounts a ON t.account_id = a.id
        WHERE t.id NOT IN (
            SELECT transaction_id FROM amortization_installments
            WHERE transaction_id IS NOT NULL AND id != ?
        )
    """, (installment_id,))

    rows = cur.fetchall()
    suggestions = []

    for row in rows:
        if hasattr(row, 'keys'):
            tx = dict(row)
        else:
            tx = dict(zip([col[0] for col in cur.description], row))

        tx_amt = abs(float(tx["amount"]))
        try:
            tx_date = datetime.strptime(str(tx["date"])[:10], "%Y-%m-%d").date()
        except Exception:
            continue

        days_diff = abs((tx_date - inst_date).days)
        amt_diff = abs(tx_amt - inst_amt)
        amt_ratio = (amt_diff / inst_amt) if inst_amt > 0 else 1.0

        is_current = (inst.get("transaction_id") == tx["id"])

        # Candidate filter: if not current, skip candidates too far off in time or amount
        if not is_current:
            if days_diff > 65:
                continue
            if amt_diff > 5.0 and amt_ratio > 0.25:
                continue

        score = 0
        reasons = []

        # Amount proximity (up to 50 pts)
        if amt_diff < 0.005:
            score += 50
            reasons.append("Betrag stimmt exakt überein")
        elif amt_diff <= 0.10:
            score += 46
            reasons.append(f"Betrag fast exakt ({amt_diff:.2f} € Differenz)")
        elif amt_diff <= 1.00:
            score += 42
            reasons.append(f"Geringe Betragsdifferenz ({amt_diff:.2f} €)")
        elif amt_ratio <= 0.02:
            score += 32
            reasons.append(f"Betrag weicht um {amt_diff:.2f} € ab ({amt_ratio*100:.1f}%)")
        elif amt_ratio <= 0.05:
            score += 24
            reasons.append(f"Betrag weicht um {amt_diff:.2f} € ab ({amt_ratio*100:.1f}%)")
        elif amt_ratio <= 0.10:
            score += 15
            reasons.append(f"Betrag weicht um {amt_diff:.2f} € ab ({amt_ratio*100:.1f}%)")
        elif amt_ratio <= 0.20:
            score += 5
            reasons.append(f"Betrag weicht um {amt_diff:.2f} € ab ({amt_ratio*100:.1f}%)")

        # Date proximity (up to 30 pts)
        if days_diff == 0:
            score += 30
            reasons.append("Gleicher Tag wie Fälligkeit")
        elif days_diff == 1:
            score += 28
            reasons.append("Fälligkeit weicht nur um 1 Tag ab")
        elif days_diff <= 3:
            score += 25
            reasons.append(f"Fälligkeit weicht um {days_diff} Tage ab (Bankarbeitstage/Wochenende)")
        elif days_diff <= 7:
            score += 20
            reasons.append(f"Fälligkeit weicht um {days_diff} Tage ab (gleiche Woche)")
        elif days_diff <= 14:
            score += 12
            reasons.append(f"Fälligkeit weicht um {days_diff} Tage ab")
        elif days_diff <= 31:
            score += 6
            reasons.append(f"Fälligkeit im selben Monat ({days_diff} Tage Differenz)")
        elif days_diff <= 65:
            score += 2

        # Text matching (up to 15 pts)
        tx_text = f"{tx.get('payee') or ''} {tx.get('purpose') or ''}".lower()
        matched = [w for w in plan_tokens if w in tx_text]
        if plan_name_lower in tx_text or (plan_tokens and len(matched) == len(plan_tokens)):
            score += 15
            reasons.append(f"Plan-Name \"{plan_name}\" im Buchungstext gefunden")
        elif matched:
            score += 12
            reasons.append(f"Stichwort \"{matched[0]}\" im Buchungstext gefunden")

        if any(term in tx_text for term in ["kredit", "tilgung", "darlehen", "rate", "rückzahlung"]):
            score += 3
            reasons.append("Buchungszweck enthält Kredit/Tilgung/Rückzahlung")

        # Account matching (up to 5 pts)
        if inst["plan_account_id"] and inst["plan_account_id"] == tx["account_id"]:
            score += 5
            reasons.append("Verrechnungskonto stimmt überein")

        # Currently linked bonus
        if is_current:
            score += 20
            reasons.append("Aktuell mit dieser Rate verknüpft")

        score = max(0, min(100, score))
        if score >= 35 or is_current:
            conf = "high" if score >= 80 else ("medium" if score >= 60 else "low")
            suggestions.append({
                "transaction_id": tx["id"],
                "date": tx["date"],
                "amount": float(tx["amount"]),
                "payee": tx["payee"] or "",
                "purpose": tx["purpose"] or "",
                "account_name": tx["account_name"] or "",
                "account_color": tx.get("account_color") or "",
                "account_id": tx["account_id"],
                "score": score,
                "confidence": conf,
                "days_diff": days_diff,
                "amount_diff": round(amt_diff, 2),
                "reasons": reasons,
                "is_current": is_current
            })

    suggestions.sort(
        key=lambda s: (1 if s["is_current"] else 0, s["score"], -s["days_diff"], -s["amount_diff"]),
        reverse=True
    )
    return suggestions[:15]


