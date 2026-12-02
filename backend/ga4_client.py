"""Cliente GA4 para consultas via Google Analytics Data API."""

from __future__ import annotations

import calendar
import json
import os
from datetime import date, timedelta
from typing import Any

from google.analytics.data_v1beta import BetaAnalyticsDataClient
from google.analytics.data_v1beta.types import (
    DateRange,
    Dimension,
    Filter,
    FilterExpression,
    FilterExpressionList,
    Metric,
    RunReportRequest,
)
from google.oauth2.service_account import Credentials

from backend.services import ga4_regras

GOOGLE_SERVICE_ACCOUNT = os.getenv("GOOGLE_SERVICE_ACCOUNT", "").strip()
# Termos de CRM (origem/midia) e acoes com cupom: editaveis no portal, ver backend/services/ga4_regras.py
GA4_TIMEOUT_SECONDS = 30
ABANDONED_CART_COUPONS = [
    "CARRINHO-100",
    "CARRINHO-50",
    "CARRINHO-30",
    "CARRINHO-15",
]
ABANDONED_CART_CRM_SCOPES = {"all", "only_crm", "non_crm"}


def _load_service_account_info() -> dict[str, Any]:
    if not GOOGLE_SERVICE_ACCOUNT:
        raise RuntimeError("Variavel GOOGLE_SERVICE_ACCOUNT nao configurada")

    try:
        return json.loads(GOOGLE_SERVICE_ACCOUNT)
    except json.JSONDecodeError as exc:
        raise RuntimeError("GOOGLE_SERVICE_ACCOUNT contem JSON invalido") from exc


def _get_ga4_client() -> BetaAnalyticsDataClient:
    service_account_info = _load_service_account_info()
    scopes = ["https://www.googleapis.com/auth/analytics.readonly"]
    credentials = Credentials.from_service_account_info(service_account_info, scopes=scopes)
    return BetaAnalyticsDataClient(credentials=credentials)


def get_sessions_yesterday(property_id: str) -> dict[str, int]:
    """Retorna sessoes e usuarios de ontem para uma propriedade GA4."""
    if not property_id or not str(property_id).strip():
        raise RuntimeError("GA4 property_id nao informado")

    ga_property = str(property_id).strip()
    if ga_property.startswith("properties/"):
        property_resource = ga_property
    else:
        property_resource = f"properties/{ga_property}"

    client = _get_ga4_client()

    try:
        request = RunReportRequest(
            property=property_resource,
            date_ranges=[DateRange(start_date="yesterday", end_date="yesterday")],
            metrics=[Metric(name="sessions"), Metric(name="totalUsers")],
        )
        response = client.run_report(request=request, timeout=GA4_TIMEOUT_SECONDS)
    except Exception as exc:
        error_type = exc.__class__.__name__
        raise RuntimeError(f"Falha ao consultar Google Analytics Data API [{error_type}]: {exc}") from exc

    sessions = 0
    users = 0
    if response.rows:
        first_row = response.rows[0]
        if len(first_row.metric_values) >= 2:
            sessions = int(first_row.metric_values[0].value or 0)
            users = int(first_row.metric_values[1].value or 0)

    return {"sessions": sessions, "users": users}


def _resolve_property_resource(property_id: str) -> str:
    if not property_id or not str(property_id).strip():
        raise RuntimeError("GA4 property_id nao informado")

    ga_property = str(property_id).strip()
    if ga_property.startswith("properties/"):
        return ga_property
    return f"properties/{ga_property}"


def _month_date_range(target_year: int, target_month: int) -> tuple[str, str]:
    last_day = calendar.monthrange(target_year, target_month)[1]
    start_date = date(target_year, target_month, 1).isoformat()
    end_date = date(target_year, target_month, last_day).isoformat()
    return start_date, end_date


def _normalize_period_to_today(start_date: str, end_date: str) -> tuple[str, str] | None:
    start = date.fromisoformat(start_date)
    end = date.fromisoformat(end_date)
    today = date.today()
    if start > today:
        return None
    if end > today:
        end = today
    if start > end:
        return None
    return start.isoformat(), end.isoformat()


def _build_crm_filter() -> FilterExpression:
    return FilterExpression(
        filter=Filter(
            field_name="sessionSourceMedium",
            string_filter=Filter.StringFilter(
                match_type=Filter.StringFilter.MatchType.FULL_REGEXP,
                value=ga4_regras.crm_regex(),
            ),
        )
    )


def _build_first_user_crm_filter() -> FilterExpression:
    return FilterExpression(
        filter=Filter(
            field_name="firstUserSourceMedium",
            string_filter=Filter.StringFilter(
                match_type=Filter.StringFilter.MatchType.FULL_REGEXP,
                value=ga4_regras.crm_regex(),
            ),
        )
    )


def _build_non_crm_filter() -> FilterExpression:
    return FilterExpression(not_expression=_build_crm_filter())


def _build_in_list_filter(field_name: str, values: list[str]) -> FilterExpression:
    return FilterExpression(
        filter=Filter(
            field_name=field_name,
            in_list_filter=Filter.InListFilter(values=values, case_sensitive=False),
        )
    )


def _date_list_yyyymmdd(start_date: str, end_date: str) -> list[str]:
    start = date.fromisoformat(start_date)
    end = date.fromisoformat(end_date)
    days = (end - start).days
    if days < 0:
        raise RuntimeError("Periodo invalido: start deve ser menor ou igual a end")
    return [(start + timedelta(days=i)).strftime("%Y%m%d") for i in range(days + 1)]


def _run_report(request: RunReportRequest, client: BetaAnalyticsDataClient):
    try:
        return client.run_report(request=request, timeout=GA4_TIMEOUT_SECONDS)
    except Exception as exc:
        error_type = exc.__class__.__name__
        raise RuntimeError(f"Falha ao consultar Google Analytics Data API [{error_type}]: {exc}") from exc


def _run_crm_report(
    client: BetaAnalyticsDataClient, property_resource: str, start_date: str, end_date: str
) -> dict[str, int | float]:
    request = RunReportRequest(
        property=property_resource,
        dimensions=[Dimension(name="sessionSourceMedium")],
        metrics=[
            Metric(name="sessions"),
            Metric(name="totalUsers"),
            Metric(name="transactions"),
            Metric(name="purchaseRevenue"),
        ],
        date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
        dimension_filter=_build_crm_filter(),
    )
    response = _run_report(request, client)

    sessions = 0
    users = 0
    transactions = 0
    purchase_revenue = 0.0

    for row in response.rows:
        metric_values = row.metric_values
        if len(metric_values) >= 4:
            sessions += int(metric_values[0].value or 0)
            users += int(metric_values[1].value or 0)
            transactions += int(metric_values[2].value or 0)
            purchase_revenue += float(metric_values[3].value or 0.0)

    return {
        "sessions": sessions,
        "totalUsers": users,
        "transactions": transactions,
        "purchaseRevenue": purchase_revenue,
    }


def _percentage_variation(current: int | float, previous: int | float) -> float | None:
    if previous == 0:
        if current == 0:
            return 0.0
        return None
    return round(((current - previous) / previous) * 100, 2)


def get_crm_monthly_report(property_id: str, year: int, month: int) -> dict[str, Any]:
    """Compara CRM do mes atual vs mesmo mes do ano anterior."""
    if month < 1 or month > 12:
        raise RuntimeError("Mes invalido. Use valores entre 1 e 12")
    if year < 2000 or year > 2100:
        raise RuntimeError("Ano invalido")

    property_resource = _resolve_property_resource(property_id)
    client = _get_ga4_client()
    today = date.today()

    current_start, current_end = _month_date_range(year, month)
    previous_start, previous_end = _month_date_range(year - 1, month)

    normalized_current = _normalize_period_to_today(current_start, current_end)
    if normalized_current is None:
        current_year = {
            "sessions": 0,
            "totalUsers": 0,
            "transactions": 0,
            "purchaseRevenue": 0.0,
        }
        last_year = {
            "sessions": 0,
            "totalUsers": 0,
            "transactions": 0,
            "purchaseRevenue": 0.0,
        }
    else:
        current_start, current_end = normalized_current

        # Para mes corrente, compara o mesmo recorte de dias do ano anterior.
        if year == today.year and month == today.month:
            previous_last_day = calendar.monthrange(year - 1, month)[1]
            previous_end = date(year - 1, month, min(today.day, previous_last_day)).isoformat()

        current_year = _run_crm_report(client, property_resource, current_start, current_end)
        last_year = _run_crm_report(client, property_resource, previous_start, previous_end)

    variation = {
        "sessions": _percentage_variation(current_year["sessions"], last_year["sessions"]),
        "totalUsers": _percentage_variation(current_year["totalUsers"], last_year["totalUsers"]),
        "transactions": _percentage_variation(current_year["transactions"], last_year["transactions"]),
        "purchaseRevenue": _percentage_variation(current_year["purchaseRevenue"], last_year["purchaseRevenue"]),
    }

    return {
        "current_year": current_year,
        "last_year": last_year,
        "variation": variation,
    }


def get_crm_range_report(property_id: str, start_date: str, end_date: str) -> dict[str, Any]:
    """Retorna métricas CRM GA4 para um intervalo de datas livre (YYYY-MM-DD)."""
    property_resource = _resolve_property_resource(property_id)
    client = _get_ga4_client()
    result = _run_crm_report(client, property_resource, start_date, end_date)
    return {"purchaseRevenue": result["purchaseRevenue"], "sessions": result["sessions"],
            "totalUsers": result["totalUsers"], "transactions": result["transactions"]}


def _validate_iso_date(date_text: str) -> str:
    try:
        return date.fromisoformat(date_text).isoformat()
    except ValueError as exc:
        raise RuntimeError("Data invalida. Use o formato YYYY-MM-DD") from exc


def get_crm_assisted_conversions(property_id: str, start_date: str, end_date: str) -> dict[str, int | float]:
    """
    Estima conversoes assistidas por CRM.

    Observacao: GA4 Data API nao expoe jornada individual completa no endpoint run_report.
    Esta implementacao usa um proxy de assistencia:
    - usuarios/sessoes CRM por sessionSourceMedium
    - conversoes/receita de usuarios com firstUserSourceMedium CRM em sessoes nao-CRM
    """
    start = _validate_iso_date(start_date)
    end = _validate_iso_date(end_date)
    normalized_period = _normalize_period_to_today(start, end)
    if normalized_period is None:
        return {
            "crm_sessions": 0,
            "crm_users": 0,
            "assisted_purchases": 0,
            "assisted_revenue": 0.0,
        }
    start, end = normalized_period
    property_resource = _resolve_property_resource(property_id)
    client = _get_ga4_client()

    # Consulta principal de CRM com dimensoes solicitadas.
    crm_request = RunReportRequest(
        property=property_resource,
        dimensions=[
            Dimension(name="sessionSourceMedium"),
            Dimension(name="date"),
            Dimension(name="sessionCampaignName"),
        ],
        metrics=[
            Metric(name="sessions"),
            Metric(name="totalUsers"),
            Metric(name="conversions"),
            Metric(name="purchaseRevenue"),
        ],
        date_ranges=[DateRange(start_date=start, end_date=end)],
        dimension_filter=_build_crm_filter(),
    )
    crm_response = _run_report(crm_request, client)

    crm_sessions = 0
    # totalUsers em linhas dimensionadas pode duplicar usuarios; usamos max por linha como proxy conservador.
    crm_users = 0
    for row in crm_response.rows:
        values = row.metric_values
        if len(values) >= 2:
            crm_sessions += int(values[0].value or 0)
            crm_users = max(crm_users, int(values[1].value or 0))

    # Assistencia: usuarios de origem CRM convertendo em sessoes nao CRM.
    assisted_filter = FilterExpression(
        and_group=FilterExpressionList(
            expressions=[
                _build_first_user_crm_filter(),
                FilterExpression(not_expression=_build_crm_filter()),
            ]
        )
    )
    assisted_request = RunReportRequest(
        property=property_resource,
        dimensions=[Dimension(name="sessionSourceMedium"), Dimension(name="date"), Dimension(name="sessionCampaignName")],
        metrics=[Metric(name="conversions"), Metric(name="purchaseRevenue")],
        date_ranges=[DateRange(start_date=start, end_date=end)],
        dimension_filter=assisted_filter,
    )
    assisted_response = _run_report(assisted_request, client)

    assisted_purchases = 0
    assisted_revenue = 0.0
    for row in assisted_response.rows:
        values = row.metric_values
        if len(values) >= 2:
            assisted_purchases += int(values[0].value or 0)
            assisted_revenue += float(values[1].value or 0.0)

    return {
        "crm_sessions": crm_sessions,
        "crm_users": crm_users,
        "assisted_purchases": assisted_purchases,
        "assisted_revenue": round(assisted_revenue, 2),
    }


def get_crm_ltv(property_id: str, start_date: str, end_date: str) -> dict[str, int | float]:
    """
    Calcula LTV da coorte CRM com firstSessionDate no periodo.
    """
    start = _validate_iso_date(start_date)
    end = _validate_iso_date(end_date)
    normalized_period = _normalize_period_to_today(start, end)
    if normalized_period is None:
        return {
            "crm_new_users": 0,
            "total_revenue_from_crm_users": 0.0,
            "crm_ltv": 0.0,
        }
    start, end = normalized_period
    today_date = date.today()
    today = today_date.isoformat()
    property_resource = _resolve_property_resource(property_id)
    client = _get_ga4_client()

    cohort_filter = FilterExpression(
        and_group=FilterExpressionList(
            expressions=[
                _build_first_user_crm_filter(),
                _build_in_list_filter("firstSessionDate", _date_list_yyyymmdd(start, end)),
            ]
        )
    )

    # Novos usuarios CRM na janela de aquisicao.
    acquired_request = RunReportRequest(
        property=property_resource,
        metrics=[Metric(name="totalUsers")],
        date_ranges=[DateRange(start_date=start, end_date=end)],
        dimension_filter=cohort_filter,
    )
    acquired_response = _run_report(acquired_request, client)
    crm_new_users = 0
    if acquired_response.rows and acquired_response.rows[0].metric_values:
        crm_new_users = int(acquired_response.rows[0].metric_values[0].value or 0)

    # Receita total dessa coorte desde a aquisicao ate hoje.
    revenue_request = RunReportRequest(
        property=property_resource,
        metrics=[Metric(name="purchaseRevenue")],
        date_ranges=[DateRange(start_date=start, end_date=today)],
        dimension_filter=cohort_filter,
    )
    revenue_response = _run_report(revenue_request, client)
    total_revenue = 0.0
    if revenue_response.rows and revenue_response.rows[0].metric_values:
        total_revenue = float(revenue_response.rows[0].metric_values[0].value or 0.0)

    crm_ltv = 0.0
    if crm_new_users > 0:
        crm_ltv = total_revenue / crm_new_users

    return {
        "crm_new_users": crm_new_users,
        "total_revenue_from_crm_users": round(total_revenue, 2),
        "crm_ltv": round(crm_ltv, 2),
    }


def get_abandoned_cart_coupon_orders(
    property_id: str, start_date: str, end_date: str, crm_scope: str = "all"
) -> dict[str, Any]:
    """Retorna pedidos e receita do periodo com cupons de carrinho abandonado."""
    return get_coupon_orders(property_id, start_date, end_date, ABANDONED_CART_COUPONS, crm_scope)


def get_coupon_orders(
    property_id: str, start_date: str, end_date: str, coupons: list[str], crm_scope: str = "all",
    match_type: str = "exact",
) -> dict[str, Any]:
    """Retorna pedidos e receita do periodo para uma lista de cupons.

    match_type='exact'  — correspondência exata (padrão)
    match_type='prefix' — começa com o prefixo informado (útil para cupons de uso único)
    """
    import re as _re
    start = _validate_iso_date(start_date)
    end = _validate_iso_date(end_date)
    normalized_scope = str(crm_scope or "all").strip().lower()
    if normalized_scope not in ABANDONED_CART_CRM_SCOPES:
        raise RuntimeError("crm_scope invalido. Use all, only_crm ou non_crm")
    normalized_coupons = [str(coupon or "").strip().upper() for coupon in coupons if str(coupon or "").strip()]
    if not normalized_coupons:
        raise RuntimeError("Informe ao menos um cupom valido")
    normalized_match = str(match_type or "exact").strip().lower()
    if normalized_match not in ("exact", "prefix"):
        raise RuntimeError("match_type invalido. Use exact ou prefix")

    normalized_period = _normalize_period_to_today(start, end)
    if normalized_period is None:
        return {
            "coupons": normalized_coupons,
            "crm_scope": normalized_scope,
            "match_type": normalized_match,
            "start_date": start,
            "end_date": end,
            "transactions": 0,
            "purchaseRevenue": 0.0,
            "orders_with_coupon": 0,
            "average_ticket": 0.0,
            "top_coupon": None,
            "by_coupon": [],
        }

    start, end = normalized_period
    property_resource = _resolve_property_resource(property_id)
    client = _get_ga4_client()

    if normalized_match == "prefix":
        safe_prefixes = [_re.escape(c) for c in normalized_coupons]
        pattern = "^(" + "|".join(safe_prefixes) + ")"
        coupon_filter = FilterExpression(
            filter=Filter(
                field_name="orderCoupon",
                string_filter=Filter.StringFilter(
                    match_type=Filter.StringFilter.MatchType.PARTIAL_REGEXP,
                    value=pattern,
                    case_sensitive=False,
                ),
            )
        )
    else:
        coupon_filter = _build_in_list_filter("orderCoupon", normalized_coupons)
    purchase_filter = FilterExpression(
        filter=Filter(
            field_name="eventName",
            string_filter=Filter.StringFilter(
                match_type=Filter.StringFilter.MatchType.EXACT,
                value="purchase",
            ),
        )
    )
    expressions = [coupon_filter, purchase_filter]
    if normalized_scope == "only_crm":
        expressions.append(_build_crm_filter())
    elif normalized_scope == "non_crm":
        expressions.append(_build_non_crm_filter())

    request = RunReportRequest(
        property=property_resource,
        dimensions=[Dimension(name="orderCoupon"), Dimension(name="sessionDefaultChannelGroup")],
        metrics=[Metric(name="transactions"), Metric(name="purchaseRevenue")],
        date_ranges=[DateRange(start_date=start, end_date=end)],
        dimension_filter=FilterExpression(and_group=FilterExpressionList(expressions=expressions)),
    )
    response = _run_report(request, client)

    # Agrega por cupom (para totais) e mantém detalhe por canal
    coupon_totals: dict[str, dict] = {}
    by_coupon_channel = []
    total_transactions = 0
    total_revenue = 0.0

    for row in response.rows:
        dimension_values = row.dimension_values
        metric_values = row.metric_values
        if len(dimension_values) < 2 or len(metric_values) < 2:
            continue

        coupon = (dimension_values[0].value or "").strip()
        channel = (dimension_values[1].value or "(não definido)").strip()
        transactions = int(metric_values[0].value or 0)
        purchase_revenue = float(metric_values[1].value or 0.0)

        total_transactions += transactions
        total_revenue += purchase_revenue

        if coupon not in coupon_totals:
            coupon_totals[coupon] = {"coupon": coupon, "transactions": 0, "purchaseRevenue": 0.0}
        coupon_totals[coupon]["transactions"] += transactions
        coupon_totals[coupon]["purchaseRevenue"] = round(coupon_totals[coupon]["purchaseRevenue"] + purchase_revenue, 2)

        by_coupon_channel.append({
            "coupon": coupon,
            "channel": channel,
            "transactions": transactions,
            "purchaseRevenue": round(purchase_revenue, 2),
        })

    by_coupon = sorted(coupon_totals.values(), key=lambda item: (-item["transactions"], item["coupon"]))
    by_coupon_channel.sort(key=lambda x: (x["coupon"], -x["transactions"]))

    average_ticket = total_revenue / total_transactions if total_transactions > 0 else 0.0
    top_coupon = None
    if by_coupon:
        leader = by_coupon[0]
        top_coupon = {
            "coupon": leader["coupon"],
            "transactions": leader["transactions"],
            "purchaseRevenue": leader["purchaseRevenue"],
            "share_of_transactions": round((leader["transactions"] / total_transactions) * 100, 2)
            if total_transactions > 0
            else 0.0,
        }

    return {
        "coupons": normalized_coupons,
        "crm_scope": normalized_scope,
        "match_type": normalized_match,
        "start_date": start,
        "end_date": end,
        "transactions": total_transactions,
        "purchaseRevenue": round(total_revenue, 2),
        "orders_with_coupon": total_transactions,
        "average_ticket": round(average_ticket, 2),
        "top_coupon": top_coupon,
        "by_coupon": by_coupon,
        "by_coupon_channel": by_coupon_channel,
    }


def get_session_duration(property_id: str, start_date: str, end_date: str) -> dict[str, Any]:
    """Retorna média de duração de sessão em segundos, total e por canal (top 10)."""
    start = _validate_iso_date(start_date)
    end = _validate_iso_date(end_date)
    normalized_period = _normalize_period_to_today(start, end)
    if normalized_period is None:
        return {"avg_session_duration": 0.0, "sessions": 0, "by_channel": [], "start_date": start, "end_date": end}
    start, end = normalized_period
    property_resource = _resolve_property_resource(property_id)
    client = _get_ga4_client()

    total_request = RunReportRequest(
        property=property_resource,
        metrics=[
            Metric(name="averageSessionDuration"),
            Metric(name="sessions"),
        ],
        date_ranges=[DateRange(start_date=start, end_date=end)],
    )
    total_response = _run_report(total_request, client)
    avg_duration = 0.0
    sessions = 0
    if total_response.rows:
        vals = total_response.rows[0].metric_values
        avg_duration = round(float(vals[0].value or 0), 1)
        sessions = int(vals[1].value or 0)

    channel_request = RunReportRequest(
        property=property_resource,
        dimensions=[Dimension(name="sessionDefaultChannelGroup")],
        metrics=[
            Metric(name="averageSessionDuration"),
            Metric(name="sessions"),
        ],
        date_ranges=[DateRange(start_date=start, end_date=end)],
    )
    channel_response = _run_report(channel_request, client)
    by_channel = []
    for row in channel_response.rows:
        dim = (row.dimension_values[0].value or "").strip()
        dur = round(float(row.metric_values[0].value or 0), 1)
        sess = int(row.metric_values[1].value or 0)
        by_channel.append({"channel": dim, "avg_session_duration": dur, "sessions": sess})
    by_channel.sort(key=lambda x: -x["sessions"])
    by_channel = by_channel[:10]

    # Aproximação de distribuição usando bounce rate + engagedSessions
    # GA4 Data API não expõe sessionDuration como dimensão; usamos métricas de engajamento
    # como proxy para estimar sessões curtas vs. longas.
    engagement_request = RunReportRequest(
        property=property_resource,
        metrics=[
            Metric(name="bounceRate"),
            Metric(name="engagedSessions"),
            Metric(name="userEngagementDuration"),
        ],
        date_ranges=[DateRange(start_date=start, end_date=end)],
    )
    engagement_response = _run_report(engagement_request, client)
    bounce_rate = 0.0
    engaged_sessions = 0
    total_engagement_secs = 0.0
    if engagement_response.rows:
        vals = engagement_response.rows[0].metric_values
        bounce_rate = round(float(vals[0].value or 0) * 100, 1)
        engaged_sessions = int(vals[1].value or 0)
        total_engagement_secs = float(vals[2].value or 0)

    non_engaged = sessions - engaged_sessions
    avg_engaged_duration = round(total_engagement_secs / engaged_sessions, 1) if engaged_sessions > 0 else 0.0

    return {
        "avg_session_duration": avg_duration,
        "sessions": sessions,
        "bounce_rate": bounce_rate,
        "engaged_sessions": engaged_sessions,
        "non_engaged_sessions": non_engaged,
        "avg_engaged_duration": avg_engaged_duration,
        "by_channel": by_channel,
        "start_date": start,
        "end_date": end,
    }


def get_item_sales(property_id: str, start_date: str, end_date: str, item_ids: list[str]) -> dict[str, Any]:
    """Retorna quantidade e receita vendidas no GA4 por item (dimensao 'itemId',
    o mesmo valor do 'skuId' usado nas URLs de produto do site), para uma lista
    de SKUs. Usado pela aba Vendas_NPI."""
    start = _validate_iso_date(start_date)
    end = _validate_iso_date(end_date)
    normalized_period = _normalize_period_to_today(start, end)
    if normalized_period is None:
        return {"items": [], "total_qtd": 0, "total_revenue": 0.0, "start_date": start, "end_date": end}
    start, end = normalized_period

    normalized_ids = [str(i or "").strip() for i in item_ids if str(i or "").strip()]
    if not normalized_ids:
        raise RuntimeError("Informe ao menos um SKU (item_id) valido")

    property_resource = _resolve_property_resource(property_id)
    client = _get_ga4_client()

    request = RunReportRequest(
        property=property_resource,
        dimensions=[Dimension(name="itemId"), Dimension(name="itemName")],
        metrics=[Metric(name="itemsPurchased"), Metric(name="itemRevenue")],
        date_ranges=[DateRange(start_date=start, end_date=end)],
        dimension_filter=_build_in_list_filter("itemId", normalized_ids),
    )
    response = _run_report(request, client)

    items = []
    total_qtd = 0
    total_revenue = 0.0
    for row in response.rows:
        dim_vals = row.dimension_values
        met_vals = row.metric_values
        if len(dim_vals) < 2 or len(met_vals) < 2:
            continue
        sku = (dim_vals[0].value or "").strip()
        item_name = (dim_vals[1].value or "").strip()
        qtd = int(met_vals[0].value or 0)
        revenue = float(met_vals[1].value or 0.0)
        total_qtd += qtd
        total_revenue += revenue
        items.append({"sku": sku, "item_name": item_name, "qtd": qtd, "revenue": round(revenue, 2)})

    items.sort(key=lambda x: -x["qtd"])
    return {
        "items": items,
        "total_qtd": total_qtd,
        "total_revenue": round(total_revenue, 2),
        "start_date": start,
        "end_date": end,
    }


def get_automation_revenue_by_campaign(
    property_id: str,
    start_date: str,
    end_date: str,
    campaign_name_regex: str = r"(?i).*anivers.*",
) -> dict[str, Any]:
    """Returns purchaseRevenue per sessionCampaignName for CRM sessions matching a regex."""
    start = _validate_iso_date(start_date)
    end = _validate_iso_date(end_date)
    normalized_period = _normalize_period_to_today(start, end)
    if normalized_period is None:
        return {"items": [], "start_date": start, "end_date": end}
    start, end = normalized_period
    property_resource = _resolve_property_resource(property_id)
    client = _get_ga4_client()

    campaign_filter = FilterExpression(
        filter=Filter(
            field_name="sessionCampaignName",
            string_filter=Filter.StringFilter(
                match_type=Filter.StringFilter.MatchType.FULL_REGEXP,
                value=campaign_name_regex,
            ),
        )
    )

    request = RunReportRequest(
        property=property_resource,
        dimensions=[Dimension(name="sessionCampaignName")],
        metrics=[Metric(name="transactions"), Metric(name="purchaseRevenue")],
        date_ranges=[DateRange(start_date=start, end_date=end)],
        dimension_filter=campaign_filter,
    )
    response = _run_report(request, client)

    items = []
    for row in response.rows:
        dim_vals = row.dimension_values
        met_vals = row.metric_values
        if len(dim_vals) < 1 or len(met_vals) < 2:
            continue
        campaign_name = (dim_vals[0].value or "").strip()
        transactions = int(met_vals[0].value or 0)
        purchase_revenue = float(met_vals[1].value or 0.0)
        items.append({
            "campaignName": campaign_name,
            "transactions": transactions,
            "purchaseRevenue": round(purchase_revenue, 2),
        })

    return {"items": items, "start_date": start, "end_date": end}


def get_coupon_actions(property_id: str, start_date: str, end_date: str) -> dict[str, Any]:
    """Pedidos e receita de cada acao com cupom (regras do portal), separando sessoes
    via CRM e fora do CRM. `receita_somada` = parte fora do CRM das acoes marcadas
    para somar na Receita GA4 (a parte via CRM ja esta nas compras de sessoes CRM)."""
    import re as _re
    start = _validate_iso_date(start_date)
    end = _validate_iso_date(end_date)
    regras = ga4_regras.carregar()
    vazio = {"transactions": 0, "purchaseRevenue": 0.0}
    acoes: list[dict[str, Any]] = []
    periodo = _normalize_period_to_today(start, end)
    client = _get_ga4_client() if periodo else None
    property_resource = _resolve_property_resource(property_id) if periodo else None

    for acao in regras["acoes"]:
        tipo = acao["tipo"]
        resumo = {"crm": dict(vazio), "nao_crm": dict(vazio)}
        por_cupom: dict[str, dict[str, Any]] = {}
        if periodo:
            if tipo == "prefixo":
                coupon_filter = FilterExpression(filter=Filter(
                    field_name="orderCoupon",
                    string_filter=Filter.StringFilter(
                        match_type=Filter.StringFilter.MatchType.PARTIAL_REGEXP,
                        value="^(" + "|".join(_re.escape(c) for c in acao["cupons"]) + ")",
                        case_sensitive=False,
                    ),
                ))
            else:
                coupon_filter = _build_in_list_filter("orderCoupon", acao["cupons"])
            purchase_filter = FilterExpression(filter=Filter(
                field_name="eventName",
                string_filter=Filter.StringFilter(match_type=Filter.StringFilter.MatchType.EXACT, value="purchase"),
            ))
            request = RunReportRequest(
                property=property_resource,
                dimensions=[Dimension(name="orderCoupon"), Dimension(name="sessionSourceMedium")],
                metrics=[Metric(name="transactions"), Metric(name="purchaseRevenue")],
                date_ranges=[DateRange(start_date=periodo[0], end_date=periodo[1])],
                dimension_filter=FilterExpression(and_group=FilterExpressionList(expressions=[coupon_filter, purchase_filter])),
                limit=100000,
            )
            for row in _run_report(request, client).rows:
                cupom = (row.dimension_values[0].value or "").strip().upper()
                lado = "crm" if ga4_regras.eh_crm(row.dimension_values[1].value) else "nao_crm"
                tx = int(row.metric_values[0].value or 0)
                rev = float(row.metric_values[1].value or 0.0)
                if tipo == "prefixo":
                    # Cupons de uso unico: agrupa pelo prefixo cadastrado.
                    cupom = next((c for c in acao["cupons"] if cupom.startswith(c)), cupom)
                resumo[lado]["transactions"] += tx
                resumo[lado]["purchaseRevenue"] += rev
                item = por_cupom.setdefault(cupom, {"coupon": cupom, "crm": dict(vazio), "nao_crm": dict(vazio)})
                item[lado]["transactions"] += tx
                item[lado]["purchaseRevenue"] += rev

        def _fechar(d: dict[str, Any]) -> dict[str, Any]:
            tx = d["crm"]["transactions"] + d["nao_crm"]["transactions"]
            rev = d["crm"]["purchaseRevenue"] + d["nao_crm"]["purchaseRevenue"]
            for lado in ("crm", "nao_crm"):
                d[lado]["purchaseRevenue"] = round(d[lado]["purchaseRevenue"], 2)
            d["transactions"] = tx
            d["purchaseRevenue"] = round(rev, 2)
            d["average_ticket"] = round(rev / tx, 2) if tx else 0.0
            return d

        item = _fechar({**acao, **resumo})
        item["by_coupon"] = sorted((_fechar(c) for c in por_cupom.values()), key=lambda c: -c["purchaseRevenue"])
        acoes.append(item)

    receita_somada = round(sum(a["nao_crm"]["purchaseRevenue"] for a in acoes if a["soma"]), 2)
    return {
        "start_date": start,
        "end_date": end,
        "termos": regras["termos"],
        "acoes": acoes,
        "receita_somada": receita_somada,
    }
