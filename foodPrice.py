import io
from pathlib import Path

import numpy as np
import pandas as pd
from flask import Flask, Response, jsonify, render_template, request

BASE = Path(__file__).resolve().parent
# picks up your CSV even if its name ends in "-v2 (1) (1)"
CSV_FILES = sorted(BASE.glob("indian_food_prices*.csv"))
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
FIELDS = {"year": "Year", "month": "Month", "state": "State", "city": "City",
          "category": "Commodity_Category", "commodity": "Commodity", "market": "Market"}
NUMERIC = ["Avg_Price", "Min_Price", "Max_Price", "Base_Year_Price",
           "Price_Index", "YoY_Inflation", "MoM_Change"]


def load_data():
    if not CSV_FILES:
        raise SystemExit(f"CSV not found. Put it in this folder: {BASE}")
    print("Using CSV:", CSV_FILES[-1].name)
    df = pd.read_csv(CSV_FILES[-1], encoding="utf-8-sig")
    df.columns = df.columns.str.strip()
    missing = {"Date", *FIELDS.values(), *NUMERIC} - set(df.columns)
    if missing:
        raise SystemExit(f"CSV is missing columns: {sorted(missing)}")
    df["Date"] = pd.to_datetime(df["Date"], errors="coerce")
    for col in NUMERIC:  # unreadable values stay NaN; they are never replaced by 0
        df[col] = pd.to_numeric(df[col], errors="coerce")
    df = df.dropna(subset=["Date", "Avg_Price", *FIELDS.values()]).drop_duplicates()
    df["Year"] = df["Year"].astype(int)
    df["Month"] = df["Month"].astype(int)
    return df.sort_values(["Date", "State", "Commodity"]).reset_index(drop=True)


DF = load_data()
app = Flask(__name__)


# ---------- helpers ----------
def num(value, digits=2):
    """Convert to a JSON-safe number (NaN/inf become None)."""
    if value is None or pd.isna(value) or not np.isfinite(value):
        return None
    return round(float(value), digits)


def nums(values, digits=2):
    return [num(v, digits) for v in values]


def apply_filters(df, args, skip=()):
    for key, column in FIELDS.items():
        value = args.get(key, "")
        if value and key not in skip:
            if key in ("year", "month"):
                if not value.isdigit():
                    raise ValueError(f"Invalid {key}: {value}")
                value = int(value)
            df = df[df[column] == value]
    if "date" not in skip:
        start, end = args.get("start", ""), args.get("end", "")
        if start and end and start > end:
            raise ValueError("Start date must not be after end date.")
        if start:
            df = df[df["Date"] >= pd.to_datetime(start, format="%Y-%m")]
        if end:
            df = df[df["Date"] <= pd.to_datetime(end, format="%Y-%m")]
    return df


def mean_by(df, key, column="Avg_Price"):
    return df.groupby(key)[column].mean()


def growth_by_commodity(args):
    """Like-for-like growth: latest selected year against the year before.

    Only (State, Commodity, Month) combinations present in BOTH years are compared,
    so partial years or a date range cannot distort the result.
    """
    selected = apply_filters(DF, args)
    if selected.empty:
        return pd.Series(dtype=float), None
    latest = int(selected["Year"].max())
    keys = ["State", "Commodity", "Month"]
    current = selected[selected["Year"] == latest].groupby(keys)["Avg_Price"].mean()
    history = apply_filters(DF, args, skip=("year", "date"))
    previous = history[history["Year"] == latest - 1].groupby(keys)["Avg_Price"].mean()
    pair = pd.concat([current.rename("now"), previous.rename("before")], axis=1, join="inner")
    if pair.empty:
        return pd.Series(dtype=float), None
    totals = pair.groupby(level="Commodity").mean()
    growth = (totals["now"] / totals["before"] - 1) * 100
    return growth.sort_values(ascending=False), f"{latest} vs {latest - 1}"


def volatility_table(df):
    """Std deviation of each commodity's monthly average price, plus CV (%)."""
    monthly = df.groupby(["Commodity", "Date"])["Avg_Price"].mean()
    stats = monthly.groupby(level="Commodity").agg(["std", "mean", "count"])
    stats = stats[stats["count"] >= 2].copy()
    stats["cv"] = stats["std"] / stats["mean"] * 100
    return stats.sort_values("cv", ascending=False)


def compare_list(df, args):
    wanted = [c for c in args.get("compare", "").split("|") if c]
    available = set(df["Commodity"])
    chosen = [c for c in wanted if c in available][:6]
    return chosen or list(mean_by(df, "Commodity").nlargest(4).index)


# ---------- pages and API ----------
@app.route("/")
def index():
    return render_template("foodPrice.html")


@app.route("/api/filters")
def api_filters():
    args = request.args
    options = {}
    for key, column in FIELDS.items():
        # options for a field respect the other selected fields
        subset = apply_filters(DF, args, skip=(key, "date"))
        options[key] = sorted(subset[column].unique().tolist())
    options["dates"] = [d.strftime("%Y-%m") for d in sorted(DF["Date"].unique())]
    return jsonify(options)


@app.route("/api/kpis")
def api_kpis():
    df = apply_filters(DF, request.args)
    if df.empty:
        return jsonify({"records": 0})
    by_item = mean_by(df, "Commodity")
    high, low = by_item.idxmax(), by_item.idxmin()
    by_date = df.groupby("Date")
    return jsonify({
        "records": len(df),
        "avg_price": num(df["Avg_Price"].mean()),
        "highest": {"value": num(by_item[high]), "name": high},
        "lowest": {"value": num(by_item[low]), "name": low},
        "yoy": num(df["YoY_Inflation"].mean()),
        "mom": num(df["MoM_Change"].mean()),
        "commodities": int(df["Commodity"].nunique()),
        "spark": {
            "avg_price": nums(by_date["Avg_Price"].mean()),
            "highest": nums(mean_by(df[df["Commodity"] == high], "Date")),
            "lowest": nums(mean_by(df[df["Commodity"] == low], "Date")),
            "yoy": nums(by_date["YoY_Inflation"].mean()),
            "mom": nums(by_date["MoM_Change"].mean()),
            "commodities": [int(v) for v in by_date["Commodity"].nunique()],
        },
    })


@app.route("/api/charts")
def api_charts():
    args = request.args
    df = apply_filters(DF, args)
    if df.empty:
        return jsonify({"empty": True})

    by_item = mean_by(df, "Commodity").sort_values(ascending=False)
    by_date = df.groupby("Date")[["YoY_Inflation", "MoM_Change", "Price_Index"]].mean()
    dates = [d.strftime("%Y-%m-%d") for d in by_date.index]
    compare = compare_list(df, args)
    subset = df[df["Commodity"].isin(compare)]

    def series(key):
        table = subset.pivot_table(index=key, columns="Commodity", values="Avg_Price", aggfunc="mean")
        return table, [{"name": c, "y": nums(table[c])} for c in compare]

    monthly, monthly_series = series("Date")

    # year-over-year growth per commodity, matched on state and month
    keys = ["State", "Commodity", "Month", "Year"]
    history = apply_filters(DF, args, skip=("year", "date"))
    cells = history[history["Commodity"].isin(compare)].groupby(keys)["Avg_Price"].mean()
    years = sorted(int(y) for y in df["Year"].unique())
    growth_series, growth_years = [], []
    for year in years:
        if (history["Year"] == year - 1).any():
            growth_years.append(year)
    for item in compare:
        values = []
        for year in growth_years:
            now = df[(df["Commodity"] == item) & (df["Year"] == year)].groupby(keys[:3])["Avg_Price"].mean()
            try:
                before = cells.xs(year - 1, level="Year")
            except KeyError:
                values.append(None)
                continue
            pair = pd.concat([now.rename("n"), before.rename("b")], axis=1, join="inner")
            values.append(num((pair["n"].mean() / pair["b"].mean() - 1) * 100) if len(pair) else None)
        growth_series.append({"name": item, "y": values})

    top = by_item.head(10)
    ranges = df.groupby("Commodity")[["Min_Price", "Avg_Price", "Max_Price"]].mean().loc[top.index]
    growth, growth_label = growth_by_commodity(args)
    vol = volatility_table(df).head(10)

    heat = df.pivot_table(index="Commodity", columns="Month", values="Avg_Price", aggfunc="mean")
    heat = heat.loc[[c for c in by_item.index if c in heat.index]]
    relative = heat.div(heat.mean(axis=1), axis=0).mul(100)

    surface = df.pivot_table(index="Year", columns="Month", values="Avg_Price", aggfunc="mean")
    year_avg = mean_by(df, "Year")
    category = df.groupby("Commodity_Category").agg(records=("Avg_Price", "size"),
                                                    price=("Avg_Price", "mean"))

    def bars(s):
        return {"x": [str(i) for i in s.index], "y": nums(s.values)}

    return jsonify({
        "empty": False,
        "compare": compare,
        "trend": {"x": [d.strftime("%Y-%m-%d") for d in monthly.index], "series": monthly_series},
        "yearly": bars(year_avg),
        "top": bars(top),
        "category": {"labels": list(category.index), "values": [int(v) for v in category["records"]],
                     "price": nums(category["price"])},
        "inflation": {"x": dates, "y": nums(by_date["YoY_Inflation"])},
        "mom": {"x": dates, "y": nums(by_date["MoM_Change"])},
        "state": bars(mean_by(df, "State").sort_values(ascending=False)),
        "range": {"x": list(ranges.index), "min": nums(ranges["Min_Price"]),
                  "avg": nums(ranges["Avg_Price"]), "max": nums(ranges["Max_Price"])},
        "index": {"x": dates, "y": nums(by_date["Price_Index"])},
        "topinfl": {**bars(growth.head(10)), "label": growth_label},
        "heatmap": {"x": [MONTHS[m - 1] for m in heat.columns], "y": list(heat.index),
                    "z": [nums(r) for r in relative.values], "price": [nums(r) for r in heat.values]},
        "market": bars(mean_by(df, "Market").sort_values(ascending=False)),
        "volatility": {"x": list(vol.index), "y": nums(vol["cv"]), "std": nums(vol["std"])},
        "growth": {"x": [str(y) for y in growth_years], "series": growth_series},
        "surface": {"x": [int(m) for m in surface.columns], "y": [int(y) for y in surface.index],
                    "z": [nums(r) for r in surface.values]},
    })


@app.route("/api/insights")
def api_insights():
    args = request.args
    df = apply_filters(DF, args)
    if df.empty:
        return jsonify([])
    by_item = mean_by(df, "Commodity")
    by_state = mean_by(df, "State")
    by_month = mean_by(df, "Month")
    out = []

    def add(title, value, detail):
        out.append({"title": title, "value": value, "detail": detail})

    add("Most expensive commodity", by_item.idxmax(), f"Average ₹{by_item.max():.2f}/kg")
    add("Least expensive commodity", by_item.idxmin(), f"Average ₹{by_item.min():.2f}/kg")
    growth, label = growth_by_commodity(args)
    if len(growth):
        add("Highest inflation commodity", growth.index[0], f"{growth.iloc[0]:+.2f}% ({label}, matched months)")
    else:
        add("Highest inflation commodity", "Not available", "No earlier year to compare with")
    add("Highest-priced state" if len(by_state) > 1 else "State in view", by_state.idxmax(),
        f"Average ₹{by_state.max():.2f}/kg")
    add("Highest-priced month" if len(by_month) > 1 else "Month in view", MONTHS[by_month.idxmax() - 1],
        f"Average ₹{by_month.max():.2f}/kg")
    vol = volatility_table(df)
    if len(vol):
        add("Most volatile commodity", vol.index[0],
            f"Std dev ₹{vol['std'].iloc[0]:.2f}, {vol['cv'].iloc[0]:.1f}% of its mean")
    else:
        add("Most volatile commodity", "Not available", "Needs at least two months")

    years = sorted(df["Year"].unique())
    change, period = None, ""
    if len(years) > 1:
        first, last = df[df["Year"] == years[0]], df[df["Year"] == years[-1]]
        months = set(first["Month"]) & set(last["Month"])
        if months:
            change = (last[last["Month"].isin(months)]["Avg_Price"].mean()
                      / first[first["Month"].isin(months)]["Avg_Price"].mean() - 1) * 100
            period = f"{years[0]} to {years[-1]}, same months"
    if change is None:
        by_date = mean_by(df, "Date")
        if len(by_date) > 1:
            change = (by_date.iloc[-1] / by_date.iloc[0] - 1) * 100
            period = f"{by_date.index[0]:%b %Y} to {by_date.index[-1]:%b %Y}"
    if change is None:
        add("Overall price trend", "Not available", "Needs at least two months")
    else:
        word = "Rising" if change > 1 else "Falling" if change < -1 else "Broadly stable"
        add("Overall price trend", word, f"{change:+.2f}% ({period})")
    return jsonify(out)


def table_view(args):
    df = apply_filters(DF, args)
    query = args.get("q", "").strip().lower()
    if query:
        text = df[["State", "City", "Market", "Commodity_Category", "Commodity"]]
        hit = np.logical_or.reduce([text[c].str.lower().str.contains(query, regex=False) for c in text])
        df = df[hit]
    sort = args.get("sort", "")
    if sort in df.columns:
        df = df.sort_values(sort, ascending=args.get("dir", "asc") == "asc", kind="stable")
    return df


@app.route("/api/data")
def api_data():
    df = table_view(request.args)
    size = min(max(request.args.get("size", 15, type=int), 1), 100)
    pages = max(1, -(-len(df) // size))
    page = min(max(request.args.get("page", 1, type=int), 1), pages)
    part = df.iloc[(page - 1) * size: page * size].copy()
    part["Date"] = part["Date"].dt.strftime("%Y-%m-%d")
    part = part.astype(object).where(part.notna(), None)
    return jsonify({"columns": list(df.columns), "rows": part.values.tolist(),
                    "total": len(df), "page": page, "pages": pages})


@app.route("/api/download")
def api_download():
    buffer = io.StringIO()
    table_view(request.args).to_csv(buffer, index=False, date_format="%Y-%m-%d")
    return Response("\ufeff" + buffer.getvalue(), mimetype="text/csv; charset=utf-8",
                    headers={"Content-Disposition": "attachment; filename=filtered_food_prices.csv"})


@app.errorhandler(ValueError)
def bad_request(error):
    return jsonify({"error": str(error)}), 400


@app.errorhandler(500)
def server_error(_error):
    return jsonify({"error": "Server error. Check the VS Code terminal for details."}), 500


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)