"""
Financial statistics and chart data aggregations.
"""

import calendar
from datetime import datetime, timedelta
from .rule_engine import get_recurring_streams_with_anchors, is_recurrence_due_in_month, get_fulfilled_recurring_stream_ids, is_stream_fulfilled

def get_dashboard_stats(conn, account_id=None, start_date=None, end_date=None, avg_months=6):
    cur = conn.cursor()

    # 1. Total Current Balance across accounts (or for selected account)
    excluded_balance = 0.0
    if account_id:
        cur.execute("SELECT initial_balance FROM accounts WHERE id = ?", (account_id,))
        acc_row = cur.fetchone()
        init_bal = acc_row[0] if acc_row else 0.0
        cur.execute("SELECT COALESCE(SUM(amount), 0.0) FROM transactions WHERE account_id = ?", (account_id,))
        tx_sum = cur.fetchone()[0]
        total_balance = init_bal + tx_sum
    else:
        # Sum only accounts where include_in_net_worth = 1 for liquid net worth
        cur.execute("""
            SELECT COALESCE(SUM(a.initial_balance + COALESCE(t.tx_sum, 0.0)), 0.0)
            FROM accounts a
            LEFT JOIN (
                SELECT account_id, SUM(amount) as tx_sum
                FROM transactions
                GROUP BY account_id
            ) t ON a.id = t.account_id
            WHERE a.include_in_net_worth = 1
        """)
        total_balance = cur.fetchone()[0]

        # Calculate sum of excluded accounts (e.g. open loans/debts)
        cur.execute("""
            SELECT COALESCE(SUM(a.initial_balance + COALESCE(t.tx_sum, 0.0)), 0.0)
            FROM accounts a
            LEFT JOIN (
                SELECT account_id, SUM(amount) as tx_sum
                FROM transactions
                GROUP BY account_id
            ) t ON a.id = t.account_id
            WHERE a.include_in_net_worth = 0
        """)
        excluded_balance = cur.fetchone()[0]

    # Filters for period
    conditions = ["t.is_transfer = 0"]
    params = []

    if account_id:
        conditions.append("t.account_id = ?")
        params.append(account_id)
    else:
        conditions.append("a.include_in_net_worth = 1")
    if start_date:
        conditions.append("t.date >= ?")
        params.append(start_date)
    if end_date:
        conditions.append("t.date <= ?")
        params.append(end_date)

    where_clause = " AND ".join(conditions)

    # 2. Total Income & Total Expenses in period
    # Income: Positive amounts in income categories (or uncategorized positive amounts) minus negative amounts in income categories.
    # Expense: Negative amounts in expense categories (or uncategorized negative amounts) minus positive amounts in expense categories (reimbursements/refunds).
    cur.execute(f"""
        SELECT 
            COALESCE(SUM(
                CASE 
                    WHEN c.type = 'income' THEN t.amount
                    WHEN c.type IS NULL AND t.amount > 0 THEN t.amount
                    ELSE 0 
                END
            ), 0.0) AS total_income,
            COALESCE(SUM(
                CASE 
                    WHEN c.type = 'expense' THEN -t.amount
                    WHEN c.type IS NULL AND t.amount < 0 THEN ABS(t.amount)
                    ELSE 0 
                END
            ), 0.0) AS total_expense
        FROM transactions t
        JOIN accounts a ON t.account_id = a.id
        LEFT JOIN categories c ON t.category_id = c.id
        WHERE {where_clause}
    """, params)
    inc_exp = cur.fetchone()
    total_income = max(0.0, round(inc_exp[0], 2))
    total_expense = max(0.0, round(inc_exp[1], 2))
    net_savings = round(total_income - total_expense, 2)
    savings_rate = round((net_savings / total_income * 100), 1) if total_income > 0 else 0.0

    # 3. Expenses by Category (net expenses: spending minus refunds)
    cur.execute(f"""
        SELECT 
            c.id, c.name, c.color, c.icon, c.parent_id, p.name as parent_name, p.color as parent_color, p.icon as parent_icon,
            COALESCE(SUM(CASE WHEN c.type = 'expense' THEN -t.amount ELSE ABS(t.amount) END), 0.0) AS total
        FROM transactions t
        JOIN accounts a ON t.account_id = a.id
        LEFT JOIN categories c ON t.category_id = c.id
        LEFT JOIN categories p ON c.parent_id = p.id
        WHERE {where_clause} AND (c.type = 'expense' OR (c.type IS NULL AND t.amount < 0))
        GROUP BY c.id
        HAVING total > 0.001
        ORDER BY total DESC
    """, params)
    category_rows = cur.fetchall()
    categories_data = []
    for r in category_rows:
        cat_id = r[0]
        cat_name = r[1] if r[1] else 'Ohne Kategorie'
        cat_color = r[2] if r[2] else '#94a3b8'
        cat_icon = r[3] if r[3] else 'help-circle'
        parent_id = r[4]
        parent_name = r[5]
        parent_color = r[6]
        parent_icon = r[7]
        val = round(r[8], 2)
        pct = round((val / total_expense * 100), 1) if total_expense > 0 else 0.0
        
        display_name = f"{parent_name} › {cat_name}" if parent_name else cat_name
        categories_data.append({
            "id": cat_id,
            "name": cat_name,
            "display_name": display_name,
            "parent_id": parent_id,
            "parent_name": parent_name,
            "parent_color": parent_color,
            "parent_icon": parent_icon,
            "color": cat_color,
            "icon": cat_icon,
            "amount": val,
            "percentage": pct
        })

    # 4. Income vs Expense Cashflow (respects selected date range)
    trend_conditions = ["t.is_transfer = 0"]
    trend_params = []
    if account_id:
        trend_conditions.append("t.account_id = ?")
        trend_params.append(account_id)
    else:
        trend_conditions.append("a.include_in_net_worth = 1")
    if start_date:
        trend_conditions.append("t.date >= ?")
        trend_params.append(start_date)
    if end_date:
        trend_conditions.append("t.date <= ?")
        trend_params.append(end_date)
    
    trend_where = " AND ".join(trend_conditions)

    now = datetime.now()
    cur_ym_str = now.strftime("%Y-%m")
    today_day = now.day

    is_short_period = False
    is_single_month = False
    all_dates = []

    if start_date and end_date:
        try:
            d1 = datetime.strptime(start_date, '%Y-%m-%d')
            d2 = datetime.strptime(end_date, '%Y-%m-%d')
            delta_days = (d2 - d1).days
            if delta_days <= 45:
                is_short_period = True
            if d1.year == d2.year and d1.month == d2.month:
                is_single_month = True
                target_year = d1.year
                target_month = d1.month
                if target_month == 12:
                    next_m = datetime(target_year + 1, 1, 1)
                else:
                    next_m = datetime(target_year, target_month + 1, 1)
                days_in_m = (next_m - timedelta(days=1)).day
                all_dates = [f"{target_year:04d}-{target_month:02d}-{day_idx:02d}" for day_idx in range(1, days_in_m + 1)]
            elif is_short_period:
                curr = d1
                while curr <= d2:
                    all_dates.append(curr.strftime('%Y-%m-%d'))
                    curr += timedelta(days=1)
        except Exception:
            pass
    else:
        is_short_period = True
        is_single_month = True
        target_year = now.year
        target_month = now.month
        if target_month == 12:
            next_m = datetime(target_year + 1, 1, 1)
        else:
            next_m = datetime(target_year, target_month + 1, 1)
        days_in_m = (next_m - timedelta(days=1)).day
        all_dates = [f"{target_year:04d}-{target_month:02d}-{day_idx:02d}" for day_idx in range(1, days_in_m + 1)]

    if is_short_period and all_dates:
        cur.execute(f"""
            SELECT 
                t.date as time_key,
                COALESCE(SUM(
                    CASE 
                        WHEN c.type = 'income' THEN t.amount
                        WHEN c.type IS NULL AND t.amount > 0 THEN t.amount
                        ELSE 0 
                    END
                ), 0.0) as income,
                COALESCE(SUM(
                    CASE 
                        WHEN c.type = 'expense' THEN -t.amount
                        WHEN c.type IS NULL AND t.amount < 0 THEN ABS(t.amount)
                        ELSE 0 
                    END
                ), 0.0) as expense
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            LEFT JOIN categories c ON t.category_id = c.id
            WHERE {trend_where}
            GROUP BY t.date
            ORDER BY time_key ASC
        """, trend_params)
        tx_by_date = {r[0]: (float(r[1]), float(r[2])) for r in cur.fetchall()}

        daily_real_inc = {d: tx_by_date.get(d, (0.0, 0.0))[0] for d in all_dates}
        daily_real_exp = {d: tx_by_date.get(d, (0.0, 0.0))[1] for d in all_dates}
        daily_forecast_inc = {d: 0.0 for d in all_dates}
        daily_forecast_exp = {d: 0.0 for d in all_dates}

        # Recurring streams
        recurring_streams = get_recurring_streams_with_anchors(conn, account_id=account_id)

        # Precalculate fulfilled recurring streams for months in range
        fulfilled_streams_by_ym = {}

        # Pending tilgungen
        amort_sql = """
            SELECT i.due_date, i.amount
            FROM amortization_installments i
            JOIN amortization_plans p ON i.plan_id = p.id
            LEFT JOIN accounts a ON p.account_id = a.id
            WHERE i.status = 'pending'
        """
        amort_params = []
        if account_id:
            amort_sql += " AND p.account_id = ?"
            amort_params.append(account_id)
        else:
            amort_sql += " AND (a.include_in_net_worth = 1 OR p.account_id IS NULL)"
        cur.execute(amort_sql, amort_params)
        pending_amort = [dict(r) for r in cur.fetchall()]

        date_set = set(all_dates)

        for d_str in all_dates:
            d_ym = d_str[:7]
            if d_ym >= cur_ym_str:
                d_num = int(d_str.split('-')[2])
                d_month = int(d_str.split('-')[1])
                d_year = int(d_str.split('-')[0])

                if d_month == 12:
                    m_next = datetime(d_year + 1, 1, 1)
                else:
                    m_next = datetime(d_year, d_month + 1, 1)
                dim = (m_next - timedelta(days=1)).day

                if d_ym not in fulfilled_streams_by_ym:
                    fulfilled_streams_by_ym[d_ym] = get_fulfilled_recurring_stream_ids(conn, d_ym, account_id, recurring_streams)
                fulfilled_ids = fulfilled_streams_by_ym[d_ym]

                for stream in recurring_streams:
                    interval = stream.get('recurrence_interval', 'monthly')
                    amt = stream['amount']
                    dom = stream.get('day_of_month') or 1
                    dom = max(1, min(dom, dim))

                    is_future_day = (d_ym > cur_ym_str) or (d_ym == cur_ym_str and d_num > today_day)

                    if is_future_day:
                        if is_stream_fulfilled(stream['id'], d_num, fulfilled_ids):
                            continue
                        if interval == 'monthly' and dom == d_num:
                            if amt > 0: daily_forecast_inc[d_str] += amt
                            elif amt < 0: daily_forecast_exp[d_str] += abs(amt)
                        elif interval == 'weekly' and (d_num - dom) % 7 == 0:
                            if amt > 0: daily_forecast_inc[d_str] += amt
                            elif amt < 0: daily_forecast_exp[d_str] += abs(amt)
                        elif interval in ('quarterly', 'yearly') and dom == d_num:
                            if is_recurrence_due_in_month(interval, stream.get('anchor_ym'), d_ym):
                                if amt > 0: daily_forecast_inc[d_str] += amt
                                elif amt < 0: daily_forecast_exp[d_str] += abs(amt)

        for amort in pending_amort:
            due_str = amort['due_date']
            if due_str in date_set:
                due_ym = due_str[:7]
                due_num = int(due_str.split('-')[2])
                is_future_day = (due_ym > cur_ym_str) or (due_ym == cur_ym_str and due_num > today_day)
                if is_future_day:
                    daily_forecast_exp[due_str] += abs(float(amort['amount']))

        labels = [f"{d.split('-')[2]}.{d.split('-')[1]}." for d in all_dates]
        today_idx = None
        now_str = now.strftime("%Y-%m-%d")
        if now_str in date_set:
            try:
                today_idx = all_dates.index(now_str)
            except ValueError:
                today_idx = None

        monthly_data = {
            "labels": labels,
            "full_dates": all_dates,
            "income": [max(0.0, round(daily_real_inc[d], 2)) for d in all_dates],
            "expense": [max(0.0, round(daily_real_exp[d], 2)) for d in all_dates],
            "forecast_income": [max(0.0, round(daily_forecast_inc[d], 2)) for d in all_dates],
            "forecast_expense": [max(0.0, round(daily_forecast_exp[d], 2)) for d in all_dates],
            "is_daily": True,
            "is_single_month": is_single_month,
            "today_index": today_idx
        }
    else:
        cur.execute(f"""
            SELECT 
                strftime('%Y-%m', t.date) as time_key,
                COALESCE(SUM(
                    CASE 
                        WHEN c.type = 'income' THEN t.amount
                        WHEN c.type IS NULL AND t.amount > 0 THEN t.amount
                        ELSE 0 
                    END
                ), 0.0) as income,
                COALESCE(SUM(
                    CASE 
                        WHEN c.type = 'expense' THEN -t.amount
                        WHEN c.type IS NULL AND t.amount < 0 THEN ABS(t.amount)
                        ELSE 0 
                    END
                ), 0.0) as expense
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            LEFT JOIN categories c ON t.category_id = c.id
            WHERE {trend_where}
            GROUP BY strftime('%Y-%m', t.date)
            ORDER BY time_key ASC
        """, trend_params)
        monthly_rows = cur.fetchall()

        monthly_data = {
            "labels": [r[0] for r in monthly_rows],
            "full_dates": [r[0] for r in monthly_rows],
            "income": [max(0.0, round(r[1], 2)) for r in monthly_rows],
            "expense": [max(0.0, round(r[2], 2)) for r in monthly_rows],
            "forecast_income": [0.0] * len(monthly_rows),
            "forecast_expense": [0.0] * len(monthly_rows),
            "is_daily": False,
            "is_single_month": False,
            "today_index": None
        }

    # 5. Expenses by Label
    cur.execute(f"""
        SELECT 
            l.id, l.name, l.color, l.is_person,
            COALESCE(SUM(
                CASE 
                    WHEN c.type = 'expense' THEN -t.amount
                    WHEN c.type IS NULL AND t.amount < 0 THEN ABS(t.amount)
                    ELSE 0 
                END
            ), 0.0) AS total,
            COUNT(t.id) as count
        FROM labels l
        JOIN transaction_labels tl ON l.id = tl.label_id
        JOIN transactions t ON tl.transaction_id = t.id
        JOIN accounts a ON t.account_id = a.id
        LEFT JOIN categories c ON t.category_id = c.id
        WHERE {where_clause} AND (c.type = 'expense' OR (c.type IS NULL AND t.amount < 0))
        GROUP BY l.id
        HAVING total > 0.001
        ORDER BY total DESC
    """, params)
    label_rows = cur.fetchall()
    labels_data = []
    for r in label_rows:
        labels_data.append({
            "id": r[0],
            "name": r[1],
            "color": r[2],
            "is_person": bool(r[3]),
            "amount": round(r[4], 2),
            "count": r[5]
        })

    # 6. Accounts summary
    cur.execute("""
        SELECT a.id, a.name, a.account_type, a.initial_balance, a.color, a.icon, a.include_in_net_worth,
               COALESCE(SUM(t.amount), 0.0) as tx_sum
        FROM accounts a
        LEFT JOIN transactions t ON a.id = t.account_id
        GROUP BY a.id
        ORDER BY a.name ASC
    """)
    accounts_data = []
    for a in cur.fetchall():
        current_bal = round(a[3] + a[7], 2)
        accounts_data.append({
            "id": a[0],
            "name": a[1],
            "account_type": a[2],
            "initial_balance": round(a[3], 2),
            "current_balance": current_bal,
            "color": a[4],
            "icon": a[5],
            "include_in_net_worth": bool(a[6])
        })

    return {
        "total_balance": round(total_balance, 2),
        "excluded_balance": round(excluded_balance, 2),
        "total_income": total_income,
        "total_expense": total_expense,
        "net_savings": net_savings,
        "savings_rate": savings_rate,
        "categories": categories_data,
        "monthly": monthly_data,
        "labels": labels_data,
        "accounts": accounts_data,
        "month_course": get_month_course_forecast(conn, account_id, start_date, end_date, avg_months=avg_months),
        "net_worth_trend": get_net_worth_trend(conn, account_id=account_id, start_date=start_date, end_date=end_date)
    }

def get_net_worth_trend(conn, account_id=None, start_date=None, end_date=None):
    """
    Computes total net worth progression over the selected period.
    Tracks accounts where include_in_net_worth = 1 (or the single selected account).
    Uses daily resolution for <= 90 days and monthly resolution for > 90 days.
    """
    cur = conn.cursor()
    if account_id:
        cur.execute("SELECT id, initial_balance, name FROM accounts WHERE id = ?", (account_id,))
        acc_rows = cur.fetchall()
    else:
        cur.execute("SELECT id, initial_balance, name FROM accounts WHERE include_in_net_worth = 1")
        acc_rows = cur.fetchall()

    if not acc_rows:
        return {
            "labels": [],
            "dates": [],
            "balances": [],
            "start_balance": 0.0,
            "end_balance": 0.0,
            "delta": 0.0,
            "delta_pct": 0.0,
            "min_balance": 0.0,
            "max_balance": 0.0,
            "is_daily": False,
            "start_date": start_date or "",
            "end_date": end_date or ""
        }

    base_initial_balance = sum(float(r[1]) for r in acc_rows)
    acc_ids = [r[0] for r in acc_rows]
    placeholders = ",".join("?" * len(acc_ids))

    if not start_date or not end_date:
        cur.execute(f"SELECT MIN(date), MAX(date) FROM transactions WHERE account_id IN ({placeholders})", acc_ids)
        min_max = cur.fetchone()
        min_tx_date = min_max[0] if min_max and min_max[0] else None
        max_tx_date = min_max[1] if min_max and min_max[1] else None
        today_str = datetime.now().strftime("%Y-%m-%d")

        if not start_date:
            start_date = min_tx_date or today_str
        if not end_date:
            end_date = max_tx_date or today_str

    try:
        d1 = datetime.strptime(start_date[:10], "%Y-%m-%d")
        d2 = datetime.strptime(end_date[:10], "%Y-%m-%d")
    except Exception:
        d1 = datetime.now().replace(day=1)
        d2 = datetime.now()
        start_date = d1.strftime("%Y-%m-%d")
        end_date = d2.strftime("%Y-%m-%d")

    if d1 > d2:
        d1, d2 = d2, d1
        start_date, end_date = end_date, start_date

    span_days = (d2 - d1).days

    # Initial balance strictly before start_date
    cur.execute(f"""
        SELECT COALESCE(SUM(amount), 0.0)
        FROM transactions
        WHERE account_id IN ({placeholders}) AND date < ?
    """, acc_ids + [start_date])
    tx_before = float(cur.fetchone()[0])
    current_balance = round(base_initial_balance + tx_before, 2)

    labels = []
    dates = []
    balances = []

    now = datetime.now()
    today_str = now.strftime("%Y-%m-%d")
    today_ym_str = today_str[:7]

    # Pre-fetch recurring streams and pending amortization if end_date > today_str
    has_future = (end_date > today_str)
    recurring_streams = get_recurring_streams_with_anchors(conn, account_id=account_id) if has_future else []
    fulfilled_streams_by_ym = {}

    amort_by_date = {}
    if has_future:
        amort_sql = """
            SELECT i.due_date, COALESCE(SUM(i.amount), 0.0)
            FROM amortization_installments i
            JOIN amortization_plans p ON i.plan_id = p.id
            LEFT JOIN accounts a ON p.account_id = a.id
            WHERE i.status = 'pending' AND i.due_date > ? AND i.due_date <= ?
        """
        amort_params = [today_str, end_date]
        if account_id:
            amort_sql += " AND p.account_id = ?"
            amort_params.append(account_id)
        else:
            amort_sql += " AND (a.include_in_net_worth = 1 OR p.account_id IS NULL)"
        amort_sql += " GROUP BY i.due_date"
        cur.execute(amort_sql, amort_params)
        for r in cur.fetchall():
            amort_by_date[r[0]] = float(r[1])

    def calc_future_day_delta(ym_str, day_num, d_str_full, days_in_m):
        delta = 0.0
        if ym_str not in fulfilled_streams_by_ym:
            fulfilled_streams_by_ym[ym_str] = get_fulfilled_recurring_stream_ids(conn, ym_str, account_id, recurring_streams)
        f_ids = fulfilled_streams_by_ym[ym_str]

        for s in recurring_streams:
            interval = s.get('recurrence_interval') or s.get('interval', 'monthly')
            anchor_ym = s.get('anchor_ym')
            if not is_recurrence_due_in_month(interval, anchor_ym, ym_str):
                continue
            dom = s.get('day_of_month') or 1
            dom = max(1, min(dom, days_in_m))
            amt = float(s.get('amount') or 0.0)

            applies = False
            if interval in ('monthly', 'quarterly', 'yearly') and dom == day_num:
                applies = True
            elif interval == 'weekly' and (day_num - dom) % 7 == 0:
                applies = True

            if applies and not is_stream_fulfilled(s['id'], day_num, f_ids):
                delta += amt

        # Subtract amortization installment
        if d_str_full in amort_by_date:
            delta -= abs(amort_by_date[d_str_full])

        return delta

    today_index = None

    if span_days <= 90:
        is_daily = True
        cur.execute(f"""
            SELECT date, COALESCE(SUM(amount), 0.0)
            FROM transactions
            WHERE account_id IN ({placeholders}) AND date >= ? AND date <= ?
            GROUP BY date
            ORDER BY date ASC
        """, acc_ids + [start_date, end_date])
        daily_tx = {r[0]: float(r[1]) for r in cur.fetchall()}

        curr = d1
        running_bal = current_balance
        idx = 0
        while curr <= d2:
            d_str = curr.strftime("%Y-%m-%d")
            if d_str in daily_tx:
                running_bal += daily_tx[d_str]

            if d_str > today_str:
                d_ym = d_str[:7]
                dim = calendar.monthrange(curr.year, curr.month)[1]
                running_bal += calc_future_day_delta(d_ym, curr.day, d_str, dim)

            if d_str == today_str:
                today_index = idx

            dates.append(d_str)
            labels.append(f"{curr.day:02d}.{curr.month:02d}.")
            balances.append(round(running_bal, 2))
            curr += timedelta(days=1)
            idx += 1
    else:
        is_daily = False
        cur.execute(f"""
            SELECT date, COALESCE(SUM(amount), 0.0)
            FROM transactions
            WHERE account_id IN ({placeholders}) AND date >= ? AND date <= ?
            GROUP BY date
            ORDER BY date ASC
        """, acc_ids + [start_date, end_date])
        tx_rows = cur.fetchall()

        month_map = {}
        for r in tx_rows:
            if r[0]:
                ym = r[0][:7]
                month_map[ym] = month_map.get(ym, 0.0) + float(r[1])

        german_months_short = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"]
        curr_year = d1.year
        curr_month = d1.month
        end_year = d2.year
        end_month = d2.month

        running_bal = current_balance
        idx = 0
        while (curr_year < end_year) or (curr_year == end_year and curr_month <= end_month):
            ym_str = f"{curr_year:04d}-{curr_month:02d}"
            if ym_str in month_map:
                running_bal += month_map[ym_str]

            # If month is current month or future month, calculate forecast for days > today_str
            if ym_str >= today_ym_str and has_future:
                dim = calendar.monthrange(curr_year, curr_month)[1]
                for d_num in range(1, dim + 1):
                    d_str_full = f"{ym_str}-{d_num:02d}"
                    if d_str_full > today_str and d_str_full <= end_date:
                        running_bal += calc_future_day_delta(ym_str, d_num, d_str_full, dim)

            if ym_str == today_ym_str:
                today_index = idx

            dates.append(ym_str)
            labels.append(f"{german_months_short[curr_month - 1]} {str(curr_year)[2:]}")
            balances.append(round(running_bal, 2))

            if curr_month == 12:
                curr_year += 1
                curr_month = 1
            else:
                curr_month += 1
            idx += 1

    if balances:
        start_bal = balances[0]
        end_bal = balances[-1]
        min_bal = min(balances)
        max_bal = max(balances)
        delta = round(end_bal - start_bal, 2)
        delta_pct = round((delta / abs(start_bal) * 100), 2) if abs(start_bal) > 0.001 else 0.0
    else:
        start_bal = round(current_balance, 2)
        end_bal = round(current_balance, 2)
        min_bal = round(current_balance, 2)
        max_bal = round(current_balance, 2)
        delta = 0.0
        delta_pct = 0.0

    return {
        "labels": labels,
        "dates": dates,
        "balances": balances,
        "start_balance": start_bal,
        "end_balance": end_bal,
        "delta": delta,
        "delta_pct": delta_pct,
        "min_balance": min_bal,
        "max_balance": max_bal,
        "is_daily": is_daily,
        "start_date": start_date,
        "end_date": end_date,
        "today_index": today_index
    }


def get_month_course_forecast(conn, account_id=None, start_date=None, end_date=None, avg_months=6):
    now = datetime.now()
    is_single_month = False
    is_current_month = False
    is_future_month = False

    if start_date:
        try:
            dt_s = datetime.strptime(start_date[:10], "%Y-%m-%d")
            cur_year = dt_s.year
            cur_month = dt_s.month
            if end_date:
                dt_e = datetime.strptime(end_date[:10], "%Y-%m-%d")
                if dt_s.year == dt_e.year and dt_s.month == dt_e.month:
                    is_single_month = True
            else:
                is_single_month = True
        except Exception:
            cur_year = now.year
            cur_month = now.month
            is_single_month = True
    else:
        cur_year = now.year
        cur_month = now.month
        is_single_month = True

    if is_single_month:
        if (cur_year, cur_month) == (now.year, now.month):
            is_current_month = True
        elif (cur_year, cur_month) > (now.year, now.month):
            is_future_month = True

    if cur_month == 12:
        next_month_start = datetime(cur_year + 1, 1, 1)
    else:
        next_month_start = datetime(cur_year, cur_month + 1, 1)
    
    last_day_dt = next_month_start - timedelta(days=1)
    days_in_month = last_day_dt.day

    if cur_year == now.year and cur_month == now.month:
        today_day = now.day
    elif (cur_year, cur_month) > (now.year, now.month):
        today_day = 0
    else:
        today_day = days_in_month

    start_date_str = f"{cur_year:04d}-{cur_month:02d}-01"
    end_date_str = f"{cur_year:04d}-{cur_month:02d}-{days_in_month:02d}"
    today_str = f"{cur_year:04d}-{cur_month:02d}-{max(1, min(today_day, days_in_month)):02d}"

    cur = conn.cursor()

    real_txs = []
    if not is_future_month:
        tx_conditions = ["t.is_transfer = 0", "t.date >= ?", "t.date <= ?"]
        tx_params = [start_date_str, today_str]

        if account_id:
            tx_conditions.append("t.account_id = ?")
            tx_params.append(account_id)
        else:
            tx_conditions.append("a.include_in_net_worth = 1")

        where_sql = " AND ".join(tx_conditions)
        cur.execute(f"""
            SELECT t.date, t.amount, c.type
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            LEFT JOIN categories c ON t.category_id = c.id
            WHERE {where_sql}
            ORDER BY t.date ASC
        """, tx_params)
        real_txs = cur.fetchall()

    daily_real_inc = {d: 0.0 for d in range(1, days_in_month + 1)}
    daily_real_exp = {d: 0.0 for d in range(1, days_in_month + 1)}

    for r in real_txs:
        try:
            d_num = int(r[0].split("-")[2])
            amt = float(r[1])
            c_type = r[2]
            if c_type == 'expense':
                if amt < 0:
                    daily_real_exp[d_num] += abs(amt)
                else:
                    daily_real_exp[d_num] -= amt
            elif c_type == 'income':
                if amt > 0:
                    daily_real_inc[d_num] += amt
                else:
                    daily_real_inc[d_num] -= abs(amt)
            else:
                if amt > 0:
                    daily_real_inc[d_num] += amt
                elif amt < 0:
                    daily_real_exp[d_num] += abs(amt)
        except Exception:
            pass

    recurring_streams = get_recurring_streams_with_anchors(conn, account_id=account_id)
    cur_ym_str = f"{cur_year:04d}-{cur_month:02d}"
    fulfilled_ids = get_fulfilled_recurring_stream_ids(conn, cur_ym_str, account_id, recurring_streams)

    daily_forecast_inc = {d: 0.0 for d in range(1, days_in_month + 1)}
    daily_forecast_exp = {d: 0.0 for d in range(1, days_in_month + 1)}

    for stream in recurring_streams:
        interval = stream.get('recurrence_interval', 'monthly')
        amt = stream['amount']
        dom = stream.get('day_of_month') or 1
        dom = max(1, min(dom, days_in_month))

        if interval == 'monthly':
            if dom > today_day and not is_stream_fulfilled(stream['id'], dom, fulfilled_ids):
                if amt > 0:
                    daily_forecast_inc[dom] += amt
                elif amt < 0:
                    daily_forecast_exp[dom] += abs(amt)
        elif interval == 'weekly':
            for d in range(today_day + 1, days_in_month + 1):
                if (d - dom) % 7 == 0:
                    if not is_stream_fulfilled(stream['id'], d, fulfilled_ids):
                        if amt > 0:
                            daily_forecast_inc[d] += amt
                        elif amt < 0:
                            daily_forecast_exp[d] += abs(amt)
        elif interval in ('quarterly', 'yearly'):
            if is_recurrence_due_in_month(interval, stream.get('anchor_ym'), cur_ym_str):
                if dom > today_day and not is_stream_fulfilled(stream['id'], dom, fulfilled_ids):
                    if amt > 0:
                        daily_forecast_inc[dom] += amt
                    elif amt < 0:
                        daily_forecast_exp[dom] += abs(amt)

    # Add pending tilgungen for this month
    amort_sql = """
        SELECT i.due_date, i.amount
        FROM amortization_installments i
        JOIN amortization_plans p ON i.plan_id = p.id
        LEFT JOIN accounts a ON p.account_id = a.id
        WHERE i.status = 'pending' AND strftime('%Y-%m', i.due_date) = ?
    """
    amort_params = [cur_ym_str]
    if account_id:
        amort_sql += " AND p.account_id = ?"
        amort_params.append(account_id)
    else:
        amort_sql += " AND (a.include_in_net_worth = 1 OR p.account_id IS NULL)"
    cur.execute(amort_sql, amort_params)
    for r in cur.fetchall():
        try:
            dom = int(r[0].split("-")[2])
            if dom > today_day and 1 <= dom <= days_in_month:
                daily_forecast_exp[dom] += abs(float(r[1]))
        except Exception:
            pass

    labels = []
    full_dates = []
    income_course = []
    expense_course = []

    cum_inc = 0.0
    cum_exp = 0.0

    german_months = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"]
    month_name_str = f"{german_months[cur_month - 1]} {cur_year}"

    for d in range(1, days_in_month + 1):
        labels.append(f"{d:02d}.{cur_month:02d}.")
        full_dates.append(f"{cur_year:04d}-{cur_month:02d}-{d:02d}")
        if d <= today_day:
            cum_inc += daily_real_inc[d]
            cum_exp += daily_real_exp[d]
        else:
            cum_inc += daily_forecast_inc[d]
            cum_exp += daily_forecast_exp[d]

        income_course.append(round(cum_inc, 2))
        expense_course.append(round(cum_exp, 2))

    # Calculate multi-month average cumulative income and expenses
    try:
        avg_months = int(avg_months)
        if avg_months not in (3, 6, 12):
            avg_months = 6
    except (ValueError, TypeError):
        avg_months = 6

    past_months_data = []
    for k in range(1, avg_months + 1):
        p_year = cur_year
        p_month = cur_month - k
        while p_month <= 0:
            p_month += 12
            p_year -= 1

        if p_month == 12:
            p_next_start = datetime(p_year + 1, 1, 1)
        else:
            p_next_start = datetime(p_year, p_month + 1, 1)
        p_last_day = (p_next_start - timedelta(days=1)).day

        p_start_str = f"{p_year:04d}-{p_month:02d}-01"
        p_end_str = f"{p_year:04d}-{p_month:02d}-{p_last_day:02d}"

        p_conditions = ["t.is_transfer = 0", "t.date >= ?", "t.date <= ?"]
        p_params = [p_start_str, p_end_str]
        if account_id:
            p_conditions.append("t.account_id = ?")
            p_params.append(account_id)
        else:
            p_conditions.append("a.include_in_net_worth = 1")

        p_where_sql = " AND ".join(p_conditions)
        cur.execute(f"""
            SELECT t.date, t.amount, c.type
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            LEFT JOIN categories c ON t.category_id = c.id
            WHERE {p_where_sql}
            ORDER BY t.date ASC
        """, p_params)
        p_txs = cur.fetchall()

        p_daily_inc = {d: 0.0 for d in range(1, p_last_day + 1)}
        p_daily_exp = {d: 0.0 for d in range(1, p_last_day + 1)}

        for r in p_txs:
            try:
                d_num = int(r[0].split("-")[2])
                amt = float(r[1])
                c_type = r[2]
                if c_type == 'expense':
                    if amt < 0:
                        p_daily_exp[d_num] += abs(amt)
                    else:
                        p_daily_exp[d_num] -= amt
                elif c_type == 'income':
                    if amt > 0:
                        p_daily_inc[d_num] += amt
                    else:
                        p_daily_inc[d_num] -= abs(amt)
                else:
                    if amt > 0:
                        p_daily_inc[d_num] += amt
                    elif amt < 0:
                        p_daily_exp[d_num] += abs(amt)
            except Exception:
                pass

        p_cum_inc = {}
        p_cum_exp = {}
        c_inc = 0.0
        c_exp = 0.0
        for d in range(1, p_last_day + 1):
            c_inc += p_daily_inc[d]
            c_exp += p_daily_exp[d]
            p_cum_inc[d] = c_inc
            p_cum_exp[d] = c_exp

        past_months_data.append({
            'last_day': p_last_day,
            'cum_inc': p_cum_inc,
            'cum_exp': p_cum_exp
        })

    avg_income = []
    avg_expense = []
    num_past = len(past_months_data)
    if num_past > 0:
        for d in range(1, days_in_month + 1):
            tot_inc = 0.0
            tot_exp = 0.0
            for pm in past_months_data:
                day_key = min(d, pm['last_day'])
                tot_inc += pm['cum_inc'].get(day_key, 0.0)
                tot_exp += pm['cum_exp'].get(day_key, 0.0)
            avg_income.append(round(tot_inc / num_past, 2))
            avg_expense.append(round(tot_exp / num_past, 2))
    else:
        avg_income = [0.0] * days_in_month
        avg_expense = [0.0] * days_in_month

    return {
        "labels": labels,
        "full_dates": full_dates,
        "income": income_course,
        "expense": expense_course,
        "avg_income": avg_income,
        "avg_expense": avg_expense,
        "avg_income_6m": avg_income,
        "avg_expense_6m": avg_expense,
        "avg_months": avg_months,
        "today_index": max(0, min(today_day - 1, days_in_month - 1)),
        "today_day": today_day,
        "days_in_month": days_in_month,
        "month_name": month_name_str,
        "is_single_month": is_single_month,
        "is_current_month": is_current_month,
        "is_future_month": is_future_month
    }

def get_day_details(conn, date_str, account_id=None):
    cur = conn.cursor()
    dt = datetime.strptime(date_str, "%Y-%m-%d")
    cur_year = dt.year
    cur_month = dt.month
    day_num = dt.day

    now = datetime.now()
    cur_ym_str = now.strftime("%Y-%m")
    target_ym_str = f"{cur_year:04d}-{cur_month:02d}"

    if cur_month == 12:
        next_m = datetime(cur_year + 1, 1, 1)
    else:
        next_m = datetime(cur_year, cur_month + 1, 1)
    days_in_month = (next_m - timedelta(days=1)).day

    german_months = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"]
    formatted_date = f"{day_num}. {german_months[cur_month - 1]} {cur_year}"

    raw_items = []

    # Real transactions on date_str
    tx_conds = ["t.date = ?", "t.is_transfer = 0"]
    tx_params = [date_str]
    if account_id:
        tx_conds.append("t.account_id = ?")
        tx_params.append(account_id)
    else:
        tx_conds.append("a.include_in_net_worth = 1")

    tx_where = " AND ".join(tx_conds)
    cur.execute(f"""
        SELECT t.id, t.date, t.amount, t.payee, t.purpose, t.notes, t.is_recurring,
               t.category_id, c.name as category_name, c.color as category_color, c.icon as category_icon, c.type as category_type,
               p.id as parent_id, p.name as parent_name,
               a.name as account_name
        FROM transactions t
        JOIN accounts a ON t.account_id = a.id
        LEFT JOIN categories c ON t.category_id = c.id
        LEFT JOIN categories p ON c.parent_id = p.id
        WHERE {tx_where}
        ORDER BY t.id DESC
    """, tx_params)
    
    for r in cur.fetchall():
        amt = float(r[2])
        raw_items.append({
            "id": f"tx_{r[0]}",
            "type": "real",
            "type_label": "Ist-Buchung",
            "title": r[3] or r[4] or "Buchung",
            "subtitle": r[4] if r[3] and r[4] else "",
            "amount": round(amt, 2),
            "account_name": r[14],
            "category_id": r[7],
            "category_name": r[8] or "Ohne Kategorie",
            "category_color": r[9] or "#94a3b8",
            "category_icon": r[10] or "help-circle",
            "category_type": r[11],
            "parent_name": r[13]
        })

    # Forecast recurring rules & amortization if future day
    today_ymd = now.strftime("%Y-%m-%d")
    is_future_day = (date_str > today_ymd)
    if is_future_day:
        recurring_streams = get_recurring_streams_with_anchors(conn, account_id=account_id)
        fulfilled_ids = get_fulfilled_recurring_stream_ids(conn, target_ym_str, account_id, recurring_streams)
        for stream in recurring_streams:
            interval = stream.get('recurrence_interval') or stream.get('interval', 'monthly')
            anchor_ym = stream.get('anchor_ym')
            if not is_recurrence_due_in_month(interval, anchor_ym, target_ym_str):
                continue

            dom = stream.get('day_of_month') or 1
            dom = max(1, min(dom, days_in_month))
            amt = float(stream.get('amount') or 0.0)

            applies = False
            if interval in ('monthly', 'quarterly', 'yearly') and dom == day_num:
                applies = True
            elif interval == 'weekly' and (day_num - dom) % 7 == 0:
                applies = True

            if applies and not is_stream_fulfilled(stream['id'], day_num, fulfilled_ids):
                title = stream.get('payee') or stream.get('title') or stream.get('name') or "Prognostizierte Buchung"
                raw_items.append({
                    "id": stream.get('id', f"rule_{len(raw_items)}"),
                    "type": "forecast",
                    "type_label": "Prognose",
                    "title": title,
                    "subtitle": stream.get('purpose') or stream.get('subtitle') or "Wiederkehrend",
                    "amount": round(amt, 2),
                    "account_name": "",
                    "category_id": stream.get('category_id'),
                    "category_name": stream.get('category_name') or "Ohne Kategorie",
                    "category_color": stream.get('category_color') or "#94a3b8",
                    "category_icon": stream.get('category_icon') or "help-circle",
                    "category_type": stream.get('category_type'),
                    "parent_name": stream.get('parent_name')
                })

        # Pending Amortization Installments on date_str
        amort_sql = """
            SELECT i.id, i.due_date, i.amount, i.installment_number, i.notes,
                   p.id as plan_id, p.name as plan_name, p.num_installments,
                   p.category_id, c.name as category_name, c.color as category_color, c.icon as category_icon, c.type as category_type,
                   parent.name as parent_name
            FROM amortization_installments i
            JOIN amortization_plans p ON i.plan_id = p.id
            LEFT JOIN accounts a ON p.account_id = a.id
            LEFT JOIN categories c ON p.category_id = c.id
            LEFT JOIN categories parent ON c.parent_id = parent.id
            WHERE i.status = 'pending' AND i.due_date = ?
        """
        amort_params = [date_str]
        if account_id:
            amort_sql += " AND p.account_id = ?"
            amort_params.append(account_id)
        else:
            amort_sql += " AND (a.include_in_net_worth = 1 OR p.account_id IS NULL)"
        cur.execute(amort_sql, amort_params)
        
        for r in cur.fetchall():
            amt = -abs(float(r[2]))
            plan_name = r[6]
            inst_num = r[3]
            total_inst = r[7]
            raw_items.append({
                "id": f"amort_{r[0]}",
                "type": "amortization",
                "type_label": "Tilgung",
                "title": f"Tilgung: {plan_name}",
                "subtitle": f"Rate {inst_num}/{total_inst}",
                "amount": round(amt, 2),
                "account_name": "",
                "category_id": r[8],
                "category_name": r[9] or "Ohne Kategorie",
                "category_color": r[10] or "#94a3b8",
                "category_icon": r[11] or "help-circle",
                "category_type": r[12],
                "parent_name": r[13]
            })

    # Group by Category
    categories_dict = {}
    total_day_net = 0.0

    for item in raw_items:
        total_day_net += item["amount"]
        cid = item["category_id"] or 0
        cat_name = item["category_name"]
        parent_name = item["parent_name"]

        display_name = f"{parent_name} › {cat_name}" if parent_name else cat_name

        if cid not in categories_dict:
            categories_dict[cid] = {
                "category_id": item["category_id"],
                "category_name": cat_name,
                "display_name": display_name,
                "category_color": item["category_color"],
                "category_icon": item["category_icon"],
                "subtotal": 0.0,
                "items": []
            }
        
        categories_dict[cid]["subtotal"] += item["amount"]
        categories_dict[cid]["items"].append(item)

    category_groups = list(categories_dict.values())
    for cat in category_groups:
        cat["subtotal"] = round(cat["subtotal"], 2)

    category_groups.sort(key=lambda x: x["display_name"])

    return {
        "date": date_str,
        "formatted_date": formatted_date,
        "total_day_net": round(total_day_net, 2),
        "total_items": len(raw_items),
        "categories": category_groups
    }

def get_settlement_calculation(conn, start_date=None, end_date=None):
    """Deprecated settlement calculation (kept for API compatibility)."""
    return {
        "persons": [],
        "settlements": [],
        "message": None
    }

def get_unterhalt_data(conn, start_date=None, end_date=None, label_ids=None, category_ids=None):
    """
    Calculates report / maintenance expenses for a given period, labels and categories.
    Groups transactions by category, sums the costs, and provides category & overall totals.
    """
    if not label_ids and not category_ids:
        return {
            "start_date": start_date,
            "end_date": end_date,
            "total_amount": 0.0,
            "total_count": 0,
            "categories": [],
            "transactions": []
        }

    cur = conn.cursor()
    conditions = ["t.is_transfer = 0"]
    params = []

    # Category filter
    if category_ids:
        c_placeholders = ",".join("?" * len(category_ids))
        conditions.append(f"t.category_id IN ({c_placeholders})")
        params.extend(category_ids)

    # Label filter
    join_labels = ""
    if label_ids:
        l_placeholders = ",".join("?" * len(label_ids))
        join_labels = "JOIN transaction_labels tl ON t.id = tl.transaction_id"
        conditions.append(f"tl.label_id IN ({l_placeholders})")
        params.extend(label_ids)

    if start_date:
        conditions.append("t.date >= ?")
        params.append(start_date)
    if end_date:
        conditions.append("t.date <= ?")
        params.append(end_date)

    where_sql = " AND ".join(conditions)

    sql = f"""
        SELECT t.id, t.date, t.amount, t.payee, t.purpose, t.notes,
               t.category_id, c.name as category_name, c.color as category_color, c.icon as category_icon,
               p.id as parent_id, p.name as parent_name,
               a.name as account_name
        FROM transactions t
        {join_labels}
        LEFT JOIN categories c ON t.category_id = c.id
        LEFT JOIN categories p ON c.parent_id = p.id
        LEFT JOIN accounts a ON t.account_id = a.id
        WHERE {where_sql}
        GROUP BY t.id
        ORDER BY t.date DESC, t.id DESC
    """
    cur.execute(sql, params)
    tx_rows = [dict(r) for r in cur.fetchall()]

    tx_ids = [r["id"] for r in tx_rows]
    labels_by_tx = {}
    if tx_ids:
        tx_placeholders = ",".join("?" * len(tx_ids))
        cur.execute(f"""
            SELECT tl.transaction_id, l.id, l.name, l.color, l.is_person
            FROM transaction_labels tl
            JOIN labels l ON tl.label_id = l.id
            WHERE tl.transaction_id IN ({tx_placeholders})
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

    # Group by category
    categories_dict = {}
    total_amount = 0.0

    transactions = []
    for r in tx_rows:
        tid = r["id"]
        tx_labels = labels_by_tx.get(tid, [])
        r["labels"] = tx_labels
        r["labels_str"] = ", ".join(l["name"] for l in tx_labels)

        # Expenses are negative, cost is positive. Income/refund reduces cost.
        raw_amt = float(r["amount"] or 0.0)
        cost = abs(raw_amt) if raw_amt < 0 else -raw_amt
        r["cost"] = round(cost, 2)
        transactions.append(r)

        cat_id = r["category_id"]
        if cat_id not in categories_dict:
            cat_name = r["category_name"]
            parent_name = r["parent_name"]
            if parent_name and cat_name:
                display_name = f"{parent_name} › {cat_name}"
            elif cat_name:
                display_name = cat_name
            else:
                display_name = "Ohne Kategorie"

            categories_dict[cat_id] = {
                "category_id": cat_id,
                "category_name": cat_name or "Ohne Kategorie",
                "parent_name": parent_name,
                "display_name": display_name,
                "color": r["category_color"] or "#94a3b8",
                "icon": r["category_icon"] or "help-circle",
                "total_amount": 0.0,
                "count": 0,
                "transactions": []
            }

        categories_dict[cat_id]["total_amount"] += cost
        categories_dict[cat_id]["count"] += 1
        categories_dict[cat_id]["transactions"].append(r)
        total_amount += cost

    category_list = []
    for cat in categories_dict.values():
        cat["total_amount"] = round(cat["total_amount"], 2)
        category_list.append(cat)

    # Sort categories by total_amount DESC, then display_name ASC
    category_list.sort(key=lambda x: (-x["total_amount"], x["display_name"]))

    return {
        "start_date": start_date,
        "end_date": end_date,
        "total_amount": round(total_amount, 2),
        "total_count": len(transactions),
        "categories": category_list,
        "transactions": transactions
    }

def get_category_cashflow(conn, months=6, end_date=None, account_id=None, category_type="expense"):
    """
    Returns monthly category cashflow data over the requested number of months.
    Aggregates transactions by parent categories and subcategories.
    Synthesizes a '(Direkt gebucht)' subcategory if a parent category has both direct bookings and subcategories.
    """
    try:
        months = int(months)
    except (ValueError, TypeError):
        months = 6
    months = max(1, min(months, 60))

    if category_type not in ("expense", "income", "all"):
        category_type = "expense"

    # Determine end year and month
    if end_date:
        try:
            dt = datetime.strptime(str(end_date)[:7], "%Y-%m")
            end_year, end_month = dt.year, dt.month
        except Exception:
            now = datetime.now()
            end_year, end_month = now.year, now.month
    else:
        now = datetime.now()
        end_year, end_month = now.year, now.month

    # Generate month keys and labels
    month_keys = []
    month_names_de = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"]
    for i in range(months - 1, -1, -1):
        m = end_month - i
        y = end_year
        while m <= 0:
            m += 12
            y -= 1
        month_keys.append(f"{y:04d}-{m:02d}")

    month_labels = []
    for mk in month_keys:
        y, m_str = mk.split("-")
        m_idx = int(m_str) - 1
        month_labels.append(f"{month_names_de[m_idx]} {y[2:]}")

    start_date_str = f"{month_keys[0]}-01"
    end_date_str = f"{month_keys[-1]}-31"

    cur = conn.cursor()

    # Get all categories for hierarchy mapping
    cur.execute("SELECT id, name, type, icon, color, parent_id FROM categories")
    all_cats = {r["id"]: dict(r) for r in cur.fetchall()}

    # Build SQL conditions
    conditions = ["t.is_transfer = 0", "t.date >= ?", "t.date <= ?"]
    params = [start_date_str, end_date_str]

    if account_id:
        try:
            acc_id = int(account_id)
            conditions.append("t.account_id = ?")
            params.append(acc_id)
        except (ValueError, TypeError):
            conditions.append("a.include_in_net_worth = 1")
    else:
        conditions.append("a.include_in_net_worth = 1")

    if category_type == "expense":
        conditions.append('(c.type = "expense" OR (c.type IS NULL AND t.amount < 0))')
        amount_expr = 'CASE WHEN c.type = "expense" THEN -t.amount ELSE ABS(t.amount) END'
    elif category_type == "income":
        conditions.append('(c.type = "income" OR (c.type IS NULL AND t.amount > 0))')
        amount_expr = 'CASE WHEN c.type = "income" THEN t.amount ELSE t.amount END'
    else:
        amount_expr = 't.amount'

    where_sql = " AND ".join(conditions)

    sql = f"""
        SELECT 
            substr(t.date, 1, 7) as month_key,
            t.category_id,
            SUM({amount_expr}) as monthly_total
        FROM transactions t
        JOIN accounts a ON t.account_id = a.id
        LEFT JOIN categories c ON t.category_id = c.id
        WHERE {where_sql}
        GROUP BY month_key, t.category_id
    """
    cur.execute(sql, params)
    rows = cur.fetchall()

    parent_data = {}
    for r in rows:
        m = r["month_key"]
        if m not in month_keys:
            continue
        val = round(float(r["monthly_total"] or 0.0), 2)
        cat_id = r["category_id"]

        if cat_id is None:
            p_id = 0
            p_name = "Ohne Kategorie"
            p_color = "#94a3b8"
            p_icon = "help-circle"
            is_sub = False
            sub_id = None
            sub_name = None
            sub_color = None
            sub_icon = None
        else:
            cat_info = all_cats.get(cat_id)
            if cat_info and cat_info.get("parent_id"):
                p_id = cat_info["parent_id"]
                parent_cat = all_cats.get(p_id, {})
                p_name = parent_cat.get("name", "Unbekannt")
                p_color = parent_cat.get("color") or "#64748b"
                p_icon = parent_cat.get("icon") or "tag"
                is_sub = True
                sub_id = cat_id
                sub_name = cat_info.get("name", "Unbekannt")
                sub_color = cat_info.get("color") or p_color
                sub_icon = cat_info.get("icon") or p_icon
            else:
                p_id = cat_id
                p_name = cat_info.get("name", "Unbekannt") if cat_info else "Unbekannt"
                p_color = (cat_info.get("color") if cat_info else None) or "#64748b"
                p_icon = (cat_info.get("icon") if cat_info else None) or "tag"
                is_sub = False
                sub_id = None
                sub_name = None
                sub_color = None
                sub_icon = None

        if p_id not in parent_data:
            parent_data[p_id] = {
                "id": p_id,
                "name": p_name,
                "color": p_color,
                "icon": p_icon,
                "direct_amounts": {mk: 0.0 for mk in month_keys},
                "subcategories": {}
            }

        if is_sub:
            if sub_id not in parent_data[p_id]["subcategories"]:
                parent_data[p_id]["subcategories"][sub_id] = {
                    "id": sub_id,
                    "name": sub_name,
                    "color": sub_color,
                    "icon": sub_icon,
                    "is_direct": False,
                    "monthly_amounts": {mk: 0.0 for mk in month_keys}
                }
            parent_data[p_id]["subcategories"][sub_id]["monthly_amounts"][m] = round(
                parent_data[p_id]["subcategories"][sub_id]["monthly_amounts"][m] + val, 2
            )
        else:
            parent_data[p_id]["direct_amounts"][m] = round(
                parent_data[p_id]["direct_amounts"][m] + val, 2
            )

    categories_result = []
    total_months = len(month_keys)

    for p_id, p in parent_data.items():
        sub_list = []
        has_sub = len(p["subcategories"]) > 0
        has_direct = any(abs(v) > 0.001 for v in p["direct_amounts"].values())

        for s_id, s in p["subcategories"].items():
            s_tot = round(sum(s["monthly_amounts"].values()), 2)
            s_avg = round(s_tot / total_months, 2)
            s["total"] = s_tot
            s["average"] = s_avg
            sub_list.append(s)

        if has_sub and has_direct:
            d_tot = round(sum(p["direct_amounts"].values()), 2)
            d_avg = round(d_tot / total_months, 2)
            sub_list.append({
                "id": f"direct_{p_id}",
                "name": "(Direkt gebucht)",
                "color": p["color"],
                "icon": p["icon"],
                "is_direct": True,
                "monthly_amounts": {mk: round(p["direct_amounts"][mk], 2) for mk in month_keys},
                "total": d_tot,
                "average": d_avg
            })

        sub_list.sort(key=lambda x: (-x["total"], x["name"]))

        parent_monthly = {}
        if sub_list:
            for mk in month_keys:
                parent_monthly[mk] = round(sum(s["monthly_amounts"][mk] for s in sub_list), 2)
        else:
            for mk in month_keys:
                parent_monthly[mk] = round(p["direct_amounts"][mk], 2)

        p_tot = round(sum(parent_monthly.values()), 2)
        p_avg = round(p_tot / total_months, 2)

        categories_result.append({
            "id": p_id,
            "name": p["name"],
            "color": p["color"],
            "icon": p["icon"],
            "monthly_amounts": parent_monthly,
            "total": p_tot,
            "average": p_avg,
            "has_subcategories": len(sub_list) > 0,
            "subcategories": sub_list
        })

    categories_result.sort(key=lambda x: (-x["total"], x["name"]))

    totals = {mk: round(sum(cat["monthly_amounts"][mk] for cat in categories_result), 2) for mk in month_keys}
    grand_total = round(sum(totals.values()), 2)
    grand_average = round(grand_total / total_months, 2)

    return {
        "months": month_keys,
        "month_labels": month_labels,
        "category_type": category_type,
        "categories": categories_result,
        "totals": totals,
        "grand_total": grand_total,
        "grand_average": grand_average
    }


