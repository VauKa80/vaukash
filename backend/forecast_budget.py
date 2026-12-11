"""
Forecast calculations for recurring transactions & Budget evaluations.
"""

from datetime import datetime, timedelta
from .rule_engine import get_recurring_streams_with_anchors, is_recurrence_due_in_month

def get_forecast_stats(conn, account_id=None):
    """
    Calculates expected income and expenses for current month and next month
    based on recurring rules and recurring transactions.
    Deduplicates recurring streams so that multiple historical transactions
    of the same stream do not cause duplicate projection entries.
    If account_id is provided, filters streams and amortization installments to that account.
    """
    cur = conn.cursor()
    recurring_streams = get_recurring_streams_with_anchors(conn, account_id=account_id)

    now = datetime.today()
    cur_year, cur_month = now.year, now.month
    next_date = now.replace(day=1) + timedelta(days=32)
    next_year, next_month = next_date.year, next_date.month

    def calc_month_forecast(target_year, target_month):
        exp = 0.0
        inc = 0.0
        for stream in recurring_streams:
            interval = stream.get('recurrence_interval') or stream.get('interval', 'monthly')
            anchor_ym = stream.get('anchor_ym')
            if not is_recurrence_due_in_month(interval, anchor_ym, target_year, target_month):
                continue

            amt = float(stream['amount'])
            if interval == 'weekly':
                val = amt * 4.33
            else:
                val = amt

            if val < 0:
                exp += abs(val)
            else:
                inc += val
        return round(inc, 2), round(exp, 2)

    cur_inc, cur_exp = calc_month_forecast(cur_year, cur_month)
    next_inc, next_exp = calc_month_forecast(next_year, next_month)

    # Include amortization plan installments for current & next month
    cur_ym_str = f"{cur_year:04d}-{cur_month:02d}"
    next_ym_str = f"{next_year:04d}-{next_month:02d}"

    amort_sql = """
        SELECT COALESCE(SUM(ABS(i.amount)), 0.0), COUNT(i.id)
        FROM amortization_installments i
        JOIN amortization_plans p ON i.plan_id = p.id
        LEFT JOIN accounts a ON p.account_id = a.id
        WHERE strftime('%Y-%m', i.due_date) = ?
    """
    if account_id:
        amort_sql_cur = amort_sql + " AND p.account_id = ?"
        params_cur = (cur_ym_str, account_id)
        params_next = (next_ym_str, account_id)
    else:
        amort_sql_cur = amort_sql + " AND (a.include_in_net_worth = 1 OR p.account_id IS NULL)"
        params_cur = (cur_ym_str,)
        params_next = (next_ym_str,)

    cur.execute(amort_sql_cur, params_cur)
    row_cur = cur.fetchone()
    cur_amort_exp = float(row_cur[0] or 0.0)
    cur_amort_count = int(row_cur[1] or 0)

    cur.execute(amort_sql_cur, params_next)
    row_next = cur.fetchone()
    next_amort_exp = float(row_next[0] or 0.0)
    next_amort_count = int(row_next[1] or 0)

    cur_exp = round(cur_exp + cur_amort_exp, 2)
    next_exp = round(next_exp + next_amort_exp, 2)

    return {
        "current_month": {"income": cur_inc, "expense": cur_exp, "net": round(cur_inc - cur_exp, 2)},
        "next_month": {"income": next_inc, "expense": next_exp, "net": round(next_inc - next_exp, 2)},
        "recurring_count": len(recurring_streams),
        "amortization_current_month": round(cur_amort_exp, 2),
        "amortization_next_month": round(next_amort_exp, 2),
        "amortization_count_current": cur_amort_count,
        "amortization_count_next": next_amort_count
    }

def get_monthly_budget_allocation(amount, period):
    """Converts a budget amount with period (monthly, quarterly, semi_annual, yearly) to a monthly rate."""
    if not amount:
        return 0.0
    if period == 'quarterly':
        return round(float(amount) / 3.0, 2)
    elif period == 'semi_annual':
        return round(float(amount) / 6.0, 2)
    elif period == 'yearly':
        return round(float(amount) / 12.0, 2)
    return round(float(amount), 2)


def get_budget_report(conn, start_date=None, end_date=None):
    """
    Evaluates budgets per category.
    Supports month-to-month rollover / sinking funds ('Spartopf') with positive/negative carryovers.
    Parent category budget equals the sum of subcategory budgets (or max of direct and subcategory budgets).
    Correctly calculates spending for expense categories (amount < 0) and earnings for income categories (amount > 0).
    """
    cur = conn.cursor()
    cur.execute("SELECT * FROM budgets")
    budgets = {b['category_id']: dict(b) for b in cur.fetchall()}

    cur.execute("SELECT * FROM categories ORDER BY type DESC, parent_id ASC, name ASC")
    categories = [dict(r) for r in cur.fetchall()]
    cat_dict = {c['id']: c for c in categories}

    date_conds = ["t.is_transfer = 0"]
    params = []
    if start_date:
        date_conds.append("t.date >= ?")
        params.append(start_date)
    if end_date:
        date_conds.append("t.date <= ?")
        params.append(end_date)
    
    where_str = " AND ".join(date_conds)
    cur.execute(f"""
        SELECT 
            t.category_id,
            COALESCE(SUM(CASE WHEN t.amount < 0 THEN ABS(t.amount) ELSE -t.amount END), 0.0) as spent_sum,
            COALESCE(SUM(CASE WHEN t.amount > 0 THEN t.amount ELSE -ABS(t.amount) END), 0.0) as income_sum
        FROM transactions t
        WHERE {where_str}
        GROUP BY t.category_id
    """, params)
    direct_sums = {row['category_id']: {'spent': row['spent_sum'], 'income': row['income_sum']} for row in cur.fetchall()}

    children_map = {}
    for c in categories:
        pid = c.get('parent_id')
        if pid:
            if pid not in children_map: children_map[pid] = []
            children_map[pid].append(c['id'])

    # Determine target month for rollover computation
    target_ym = None
    if start_date:
        target_ym = start_date[:7]
    elif end_date:
        target_ym = end_date[:7]
    else:
        target_ym = datetime.today().strftime('%Y-%m')

    # Rollover calculation per category
    # Pre-fetch monthly historical transactions grouped by category and year-month up to target_ym
    rollover_active_cats = [cid for cid, b in budgets.items() if b.get('rollover_enabled') and b.get('amount', 0.0) > 0]
    monthly_tx_history = {}
    if rollover_active_cats and target_ym:
        cur.execute(f"""
            SELECT 
                category_id,
                strftime('%Y-%m', date) as ym,
                COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE -amount END), 0.0) as spent_sum,
                COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE -ABS(amount) END), 0.0) as income_sum
            FROM transactions
            WHERE is_transfer = 0 AND strftime('%Y-%m', date) <= ?
            GROUP BY category_id, ym
        """, (target_ym,))
        for r in cur.fetchall():
            cid = r['category_id']
            if cid not in monthly_tx_history:
                monthly_tx_history[cid] = {}
            monthly_tx_history[cid][r['ym']] = {'spent': r['spent_sum'], 'income': r['income_sum']}

    def compute_category_rollover(cid):
        b = budgets.get(cid)
        if not b or not b.get('rollover_enabled') or not target_ym:
            return 0.0
        start_ym = (b.get('rollover_start_date') or '')[:7]
        if not start_ym:
            start_ym = target_ym
        if start_ym > target_ym:
            return 0.0

        target_y, target_m = int(target_ym[:4]), int(target_ym[5:7])
        start_y, start_m = int(start_ym[:4]), int(start_ym[5:7])

        monthly_alloc = get_monthly_budget_allocation(b.get('amount', 0.0), b.get('period', 'monthly'))
        c_type = cat_dict.get(cid, {}).get('type', 'expense')
        carry = float(b.get('initial_balance', 0.0) or 0.0)

        cy, cm = start_y, start_m
        while (cy, cm) < (target_y, target_m):
            ym_str = f"{cy:04d}-{cm:02d}"
            tx = monthly_tx_history.get(cid, {}).get(ym_str, {})
            spent = tx.get('income' if c_type == 'income' else 'spent', 0.0)
            avail = round(carry + monthly_alloc, 2)
            carry = round(avail - spent, 2)
            cm += 1
            if cm > 12:
                cm = 1
                cy += 1

        return carry

    category_carryover = {}
    for cid in rollover_active_cats:
        category_carryover[cid] = compute_category_rollover(cid)

    report = []
    for c in categories:
        cid = c['id']
        c_name = c['name']
        c_parent = c.get('parent_id')
        c_type = c['type']
        
        subs = children_map.get(cid, [])

        b_entry = budgets.get(cid, {})
        direct_raw_amount = b_entry.get('amount', 0.0)
        direct_period = b_entry.get('period', 'monthly')
        direct_budget = get_monthly_budget_allocation(direct_raw_amount, direct_period)
        is_rollover = bool(b_entry.get('rollover_enabled', 0))
        direct_carryover = category_carryover.get(cid, 0.0) if is_rollover else 0.0

        if subs:
            sub_budgets_sum = sum(
                get_monthly_budget_allocation(budgets.get(sub_id, {}).get('amount', 0.0), budgets.get(sub_id, {}).get('period', 'monthly'))
                for sub_id in subs
            )
            sub_carryover_sum = sum(category_carryover.get(sub_id, 0.0) for sub_id in subs if budgets.get(sub_id, {}).get('rollover_enabled'))
            has_sub_rollovers = any(budgets.get(sub_id, {}).get('rollover_enabled') for sub_id in subs)

            if sub_budgets_sum > direct_budget:
                effective_budget = sub_budgets_sum
                effective_carryover = sub_carryover_sum
                rollover_active_flag = has_sub_rollovers
            else:
                effective_budget = direct_budget
                effective_carryover = direct_carryover if is_rollover else (sub_carryover_sum if has_sub_rollovers else 0.0)
                rollover_active_flag = is_rollover or has_sub_rollovers
        else:
            effective_budget = direct_budget
            effective_carryover = direct_carryover
            rollover_active_flag = is_rollover

        if c_type == 'income':
            actual_amount = direct_sums.get(cid, {}).get('income', 0.0)
            for sub_id in subs:
                actual_amount += direct_sums.get(sub_id, {}).get('income', 0.0)
        else:
            actual_amount = direct_sums.get(cid, {}).get('spent', 0.0)
            for sub_id in subs:
                actual_amount += direct_sums.get(sub_id, {}).get('spent', 0.0)

        actual_amount = max(0.0, round(actual_amount, 2))
        effective_budget = round(effective_budget, 2)
        effective_carryover = round(effective_carryover, 2)
        available_budget = round(effective_budget + effective_carryover, 2)
        
        if c_type == 'income':
            # For income categories, remaining is positive when income exceeds target (surplus)
            # and negative when target is not yet met (missing income)
            remaining = round(actual_amount - available_budget, 2)
        else:
            remaining = round(available_budget - actual_amount, 2)

        # Percentage calculation: compared to available_budget if rollover, else effective_budget
        base_budget = available_budget if rollover_active_flag and available_budget > 0 else effective_budget
        pct = round((actual_amount / base_budget * 100), 1) if base_budget > 0 else 0.0

        is_over = False
        if c_type == 'expense':
            if rollover_active_flag:
                if actual_amount > available_budget:
                    is_over = True
            elif effective_budget > 0 and actual_amount > effective_budget:
                is_over = True

        report.append({
            "category_id": cid,
            "name": c_name,
            "parent_id": c_parent,
            "parent_name": cat_dict[c_parent]['name'] if c_parent and c_parent in cat_dict else None,
            "type": c_type,
            "color": c['color'],
            "icon": c['icon'],
            "budget": effective_budget,
            "direct_budget": direct_budget,
            "raw_amount": direct_raw_amount,
            "period": direct_period,
            "rollover_enabled": 1 if rollover_active_flag else 0,
            "rollover_start_date": b_entry.get('rollover_start_date'),
            "initial_balance": b_entry.get('initial_balance', 0.0),
            "carryover": effective_carryover,
            "available": available_budget,
            "spent": actual_amount,
            "remaining": remaining,
            "percentage": pct,
            "has_budget": bool(effective_budget > 0 or (rollover_active_flag and available_budget > 0)),
            "is_over_budget": is_over,
            "is_parent": bool(subs)
        })

    return report


def calculate_budget_suggestion(conn, category_id, ref_date=None):
    """
    Calculates a proposed budget for a category based on historical transactions.
    Supports both expense and income categories, as well as parent categories (aggregating subcategories).
    """
    cur = conn.cursor()
    cur.execute("SELECT * FROM categories WHERE id = ?", (category_id,))
    cat_row = cur.fetchone()
    if not cat_row:
        return None
    category = dict(cat_row)

    # Subcategories (if this is a parent category)
    cur.execute("SELECT id, name FROM categories WHERE parent_id = ?", (category_id,))
    sub_rows = [dict(r) for r in cur.fetchall()]
    sub_ids = [r['id'] for r in sub_rows]
    all_cat_ids = [category_id] + sub_ids

    # Current budget
    cur.execute("SELECT amount FROM budgets WHERE category_id = ?", (category_id,))
    b_row = cur.fetchone()
    current_budget = float(b_row['amount']) if b_row else 0.0

    # Determine reference year and month
    now = datetime.today()
    ref_year = now.year
    ref_month = now.month
    if ref_date:
        try:
            if len(ref_date) == 7: # YYYY-MM
                ref_dt = datetime.strptime(ref_date, "%Y-%m")
            else:
                ref_dt = datetime.strptime(ref_date[:10], "%Y-%m-%d")
            ref_year = ref_dt.year
            ref_month = ref_dt.month
        except Exception:
            pass

    cur_ym = f"{ref_year:04d}-{ref_month:02d}"

    is_expense = (category['type'] == 'expense')
    sign_filter = "amount < 0" if is_expense else "amount > 0"
    amount_expr = "ABS(amount)" if is_expense else "amount"
    placeholders = ",".join("?" for _ in all_cat_ids)

    # Monthly aggregation
    cur.execute(f"""
        SELECT 
            strftime('%Y-%m', date) as ym,
            COUNT(*) as tx_count,
            SUM({amount_expr}) as total_amount
        FROM transactions
        WHERE category_id IN ({placeholders})
          AND is_transfer = 0
          AND {sign_filter}
        GROUP BY ym
        ORDER BY ym DESC
    """, all_cat_ids)
    monthly_rows = [dict(r) for r in cur.fetchall()]
    monthly_map = {r['ym']: r for r in monthly_rows}

    # Historical bounds & overall sum
    cur.execute(f"""
        SELECT 
            MIN(date) as min_date, 
            MAX(date) as max_date, 
            COUNT(*) as total_tx, 
            SUM({amount_expr}) as total_spent
        FROM transactions
        WHERE category_id IN ({placeholders})
          AND is_transfer = 0
          AND {sign_filter}
    """, all_cat_ids)
    stat_row = dict(cur.fetchone())
    min_date = stat_row['min_date']

    def get_prior_months(y, m, count):
        months = []
        cy, cm = y, m
        for _ in range(count):
            cm -= 1
            if cm == 0:
                cm = 12
                cy -= 1
            months.append(f"{cy:04d}-{cm:02d}")
        return months

    prior_12 = get_prior_months(ref_year, ref_month, 12)

    if min_date:
        min_y, min_m = int(min_date[:4]), int(min_date[5:7])
        active_prior_months = max(1, (ref_year - min_y) * 12 + (ref_month - min_m))
    else:
        active_prior_months = 0

    def calc_avg(months_list):
        if not min_date or active_prior_months == 0:
            return 0.0
        divisor = min(len(months_list), active_prior_months)
        if divisor <= 0:
            return 0.0
        tot = sum(monthly_map.get(m, {}).get('total_amount', 0.0) for m in months_list)
        return round(tot / divisor, 2)

    avg_3m = calc_avg(prior_12[:3])
    avg_6m = calc_avg(prior_12[:6])
    avg_12m = calc_avg(prior_12[:12])

    month_names_de = [
        "", "Januar", "Februar", "März", "April", "Mai", "Juni",
        "Juli", "August", "September", "Oktober", "November", "Dezember"
    ]

    def format_ym_label(ym_str):
        try:
            y, m = int(ym_str[:4]), int(ym_str[5:7])
            return f"{month_names_de[m]} {y}"
        except Exception:
            return ym_str

    # Build history list for modal display
    history = []
    # If there are transactions in current month, include it as ongoing
    if cur_ym in monthly_map:
        history.append({
            "ym": cur_ym,
            "label": format_ym_label(cur_ym) + " (laufend)",
            "is_current": True,
            "total": round(monthly_map[cur_ym]['total_amount'], 2),
            "count": monthly_map[cur_ym]['tx_count']
        })

    for m in prior_12[:12]:
        item = monthly_map.get(m)
        history.append({
            "ym": m,
            "label": format_ym_label(m),
            "is_current": False,
            "total": round(item['total_amount'], 2) if item else 0.0,
            "count": item['tx_count'] if item else 0
        })

    # Pick sensible default suggested amount: 3 months average preferred, then 6m, then 12m
    if avg_3m > 0:
        suggested = avg_3m
        default_period = "3m"
    elif avg_6m > 0:
        suggested = avg_6m
        default_period = "6m"
    elif avg_12m > 0:
        suggested = avg_12m
        default_period = "12m"
    elif cur_ym in monthly_map and monthly_map[cur_ym]['total_amount'] > 0:
        suggested = round(monthly_map[cur_ym]['total_amount'], 2)
        default_period = "current"
    else:
        suggested = 0.0
        default_period = "none"

    return {
        "category_id": category_id,
        "name": category['name'],
        "type": category['type'],
        "color": category.get('color', '#6366f1'),
        "icon": category.get('icon', 'tag'),
        "is_parent": bool(sub_ids),
        "subcategories_count": len(sub_ids),
        "current_budget": current_budget,
        "suggested_amount": suggested,
        "default_period": default_period,
        "averages": {
            "3m": avg_3m,
            "6m": avg_6m,
            "12m": avg_12m
        },
        "history": history,
        "total_transactions": stat_row['total_tx'] or 0,
        "total_spent": round(stat_row['total_spent'] or 0.0, 2),
        "has_data": bool(stat_row['total_tx'])
    }

