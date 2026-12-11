import os
import re
import time
import base64
import uuid
import threading
from datetime import datetime, date, timedelta
from cryptography.fernet import Fernet, InvalidToken
import fints.utils
import fints.client
import fints.formals
from fints.client import FinTS3PinTanClient, NeedTANResponse
from fints.exceptions import (
    FinTSClientPINError,
    FinTSClientTemporaryAuthError,
    FinTSSCARequiredError,
    FinTSConnectionError,
    FinTSClientError,
    FinTSDialogError,
    FinTSDialogInitError,
)
from fints.segments.dialog import HIRMG2, HIRMS2
from fints.models import SEPAAccount
import mt940.models
from mt940.options import Options
from .logger import logger

# Patch MT940 parsing so recipient/applicant IBAN (?31) is separated from applicant name (?32)
# instead of being concatenated without spaces into applicant_name.
def _patched_mt940_to_array(data):
    data = data.replace("@@", "\r\n")
    data = data.replace("-0000", "+0000")
    transactions = mt940.models.Transactions(options=Options(applicant_iban=True))
    return transactions.parse(data)

fints.utils.mt940_to_array = _patched_mt940_to_array
fints.client.mt940_to_array = _patched_mt940_to_array


# Patch account segment construction to safely handle missing or empty BIC
def _sepa_country_numeric(acc) -> str:
    bic = getattr(acc, "bic", None) or ""
    if len(bic) >= 6:
        alpha = bic[4:6].upper()
        if alpha in fints.formals.BankIdentifier.COUNTRY_ALPHA_TO_NUMERIC:
            return fints.formals.BankIdentifier.COUNTRY_ALPHA_TO_NUMERIC[alpha]
    iban = getattr(acc, "iban", None) or ""
    if len(iban) >= 2:
        alpha = iban[:2].upper()
        if alpha in fints.formals.BankIdentifier.COUNTRY_ALPHA_TO_NUMERIC:
            return fints.formals.BankIdentifier.COUNTRY_ALPHA_TO_NUMERIC[alpha]
    return "280"

def _patched_ktz1_from_sepa(cls, acc):
    return cls(
        is_sepa=True,
        iban=acc.iban,
        bic=acc.bic,
        account_number=acc.accountnumber,
        subaccount_number=acc.subaccount,
        bank_identifier=fints.formals.BankIdentifier(
            country_identifier=_sepa_country_numeric(acc),
            bank_code=acc.blz
        )
    )

def _patched_account2_from_sepa(cls, acc):
    return cls(
        account_number=acc.accountnumber,
        subaccount_number=acc.subaccount,
        country_identifier=_sepa_country_numeric(acc),
        bank_code=acc.blz,
    )

def _patched_account3_from_sepa(cls, acc):
    return cls(
        account_number=acc.accountnumber,
        subaccount_number=acc.subaccount,
        bank_identifier=fints.formals.BankIdentifier(
            country_identifier=_sepa_country_numeric(acc),
            bank_code=acc.blz
        )
    )

fints.formals.KTZ1.from_sepa_account = classmethod(_patched_ktz1_from_sepa)
fints.formals.Account2.from_sepa_account = classmethod(_patched_account2_from_sepa)
fints.formals.Account3.from_sepa_account = classmethod(_patched_account3_from_sepa)


def pick_best_tan_mechanism(mechs: dict, preferred: str = None) -> str | None:
    if not mechs:
        return None
    mechs_str = {str(k): v for k, v in mechs.items()}
    if preferred and str(preferred) in mechs_str and str(preferred) != "999":
        for k in mechs:
            if str(k) == str(preferred):
                return k

    # 1. Look for decoupled pushTAN (process 'S' or name with push/decoupled)
    for k, param in mechs.items():
        if str(k) == "999":
            continue
        process = getattr(param, "tan_process", "")
        name = getattr(param, "name", "").lower()
        tech = getattr(param, "tech_id", "").lower()
        if process == "S" or "push" in name or "decoupled" in name or "push" in tech or "decoupled" in tech:
            return k

    # 2. Look for any mechanism that is not '999'
    for k in mechs:
        if str(k) != "999":
            return k

    return next(iter(mechs.keys()), None)


_orig_get_tan_segment = FinTS3PinTanClient._get_tan_segment

def _patched_get_tan_segment(self, orig_seg, tan_process, tan_seg=None):
    mechs = self.get_tan_mechanisms()
    if not mechs:
        raise FinTSClientError("Keine TAN-Verfahren von der Bank verfügbar.")
    curr = str(self.get_current_tan_mechanism() or "")
    if curr not in mechs or curr == "999":
        chosen = pick_best_tan_mechanism(mechs)
        if chosen:
            self.set_tan_mechanism(chosen)
        else:
            raise FinTSClientError(f"Kein passendes TAN-Verfahren gefunden (Verfügbar: {list(mechs.keys())}).")
    return _orig_get_tan_segment(self, orig_seg, tan_process, tan_seg=tan_seg)

FinTS3PinTanClient._get_tan_segment = _patched_get_tan_segment


_orig_send_tan = FinTS3PinTanClient.send_tan

def _patched_send_tan(self, challenge: NeedTANResponse, tan: str):
    """
    Patched send_tan to safely handle callable challenge.resume_method
    (e.g. from _send_with_possible_retry) and avoid TypeError in getattr().
    """
    with self._get_dialog() as dialog:
        if challenge.decoupled:
            tan_seg = self._get_tan_segment(challenge.command_seg, 'S', challenge.tan_request)
        else:
            tan_seg = self._get_tan_segment(challenge.command_seg, '2', challenge.tan_request)
            self._pending_tan = tan

        vop_seg = []
        if (
            getattr(challenge, "vop_result", None)
            and getattr(challenge.vop_result, "vop_single_result", None)
            and challenge.vop_result.vop_single_result.result == 'RCVC'
        ):
            vop_seg = [fints.client.HKVPA1(vop_id=challenge.vop_result.vop_id)]
        segments = vop_seg + [tan_seg]
        response = dialog.send(*segments)

        if challenge.decoupled:
            # TAN process = S
            status_segment = response.find_segment_first('HITAN')
            if not status_segment:
                raise FinTSClientError("No TAN status received.")
            for resp in response.responses(tan_seg):
                if resp.code == '3956':
                    return NeedTANResponse(
                        challenge.command_seg,
                        challenge.tan_request,
                        challenge.resume_method,
                        challenge.tan_request_structured,
                        challenge.decoupled,
                    )

        if callable(challenge.resume_method):
            resume_func = challenge.resume_method
        else:
            resume_func = getattr(self, challenge.resume_method)
        return resume_func(challenge.command_seg, response)

FinTS3PinTanClient.send_tan = _patched_send_tan


# ---------------------------------------------------------------------------
# FinTS Response & Error Logging Patches
# ---------------------------------------------------------------------------

def _format_fints_response(resp) -> str:
    """Formatiert ein Response-Objekt der Bank lesbar für das Logging."""
    code = getattr(resp, "code", "") or "????"
    text = getattr(resp, "text", "") or ""
    params = getattr(resp, "parameters", None) or []
    param_str = f" ({', '.join(str(p) for p in params if p)})" if params else ""
    return f"[{code}] {text}{param_str}".strip()


def _log_bank_response(resp, seg_type: str = None, seg_ref: int = None):
    """
    Protokolliert eine Rückmeldung der Bank (HIRMG / HIRMS) im VauKash-Logger.
    Erfolg (0xxx): INFO
    Warnung/Hinweis (3xxx): WARNING
    Fehler (9xxx und sonstige): ERROR
    """
    code = str(getattr(resp, "code", "") or "")
    text = str(getattr(resp, "text", "") or "").strip()
    params = list(getattr(resp, "parameters", []) or [])
    param_str = f" | Parameter: {params}" if params else ""
    ref_str = f" (Segment: {seg_type or 'HIRMS'}{f', Ref: {seg_ref}' if seg_ref is not None else ''})" if (seg_type or seg_ref is not None) else " (Gesamtnachricht)"

    log_msg = f"Bank-Rückmeldung{ref_str}: [{code}] {text}{param_str}"

    if code.startswith(("0", "1")):
        logger.info(log_msg)
    elif code.startswith("3"):
        logger.warning(log_msg)
    else:
        logger.error(log_msg)


_orig_process_response_message = fints.client.FinTS3PinTanClient.process_response_message

def _patched_process_response_message(self, dialog, message, internal_send=True):
    """
    Erweitertes process_response_message:
    - Protokolliert ausnahmslos alle Institutsrückmeldungen (HIRMG2 und HIRMS2)
      auch wenn internal_send=True ist (z. B. bei dialog.init(), _ensure_system_id).
    - Speichert die letzten Rückmeldungen am Client-Objekt für Fehlerdiagnosen ab.
    """
    if not hasattr(self, "_last_institute_responses"):
        self._last_institute_responses = []

    # Map message segment numbers to types if available
    seg_types_by_num = {}
    try:
        for s in getattr(message, "segments", []):
            hdr = getattr(s, "header", None)
            if hdr and getattr(hdr, "number", None) is not None:
                seg_types_by_num[hdr.number] = getattr(hdr, "type", "")
    except Exception:
        pass

    # Gesamtrückmeldungen (HIRMG2)
    for seg in message.find_segments(HIRMG2):
        for resp in getattr(seg, "responses", []):
            _log_bank_response(resp, seg_type="HIRMG")
            self._last_institute_responses.append(resp)

    # Segmentrückmeldungen (HIRMS2)
    for seg in message.find_segments(HIRMS2):
        hdr = getattr(seg, "header", None)
        ref_num = getattr(hdr, "reference", None)
        ref_type = seg_types_by_num.get(ref_num, "HIRMS")
        for resp in getattr(seg, "responses", []):
            _log_bank_response(resp, seg_type=ref_type, seg_ref=ref_num)
            self._last_institute_responses.append(resp)

    return _orig_process_response_message(self, dialog, message, internal_send=internal_send)

fints.client.FinTS3PinTanClient.process_response_message = _patched_process_response_message


_orig_process_response = FinTS3PinTanClient._process_response

def _patched_process_response(self, dialog, segment, response):
    """
    Erweitertes _process_response:
    - Reicht Bank-Rückmeldecode und Fehlertext in die Exceptions weiter,
      damit aufrufende Schichten direkt erkennen, warum die Bank den Dialog abgelehnt hat.
    """
    try:
        return _orig_process_response(self, dialog, segment, response)
    except (FinTSClientPINError, FinTSClientTemporaryAuthError, FinTSSCARequiredError, FinTSClientError) as err:
        resp_fmt = _format_fints_response(response)
        orig_msg = str(err).strip()
        new_msg = f"{orig_msg} (Bank-Rückmeldung: {resp_fmt})" if resp_fmt else orig_msg
        err.args = (new_msg,)
        raise

FinTS3PinTanClient._process_response = _patched_process_response


def get_client_bank_error_summary(client) -> str:
    """
    Gibt eine zusammenfassende Zeichenkette aller 9xxx-Fehlercodes zurück,
    die während der aktuellen Sitzung empfangen wurden.
    """
    resps = getattr(client, "_last_institute_responses", [])
    errors = [
        _format_fints_response(r) for r in resps
        if str(getattr(r, "code", "")).startswith("9")
    ]
    if errors:
        return " | ".join(errors)
    return ""


def enrich_fints_error(e: Exception, client=None) -> str:
    """
    Ergänzt eine Fehlermeldung um konkrete Bank-Fehlercodes, falls noch nicht enthalten.
    """
    msg = str(e).strip() if str(e).strip() else type(e).__name__
    if client:
        summary = get_client_bank_error_summary(client)
        if summary and summary not in msg:
            msg = f"{msg} [Bank: {summary}]"
    return msg


def _get_sepa_accounts_from_info(client) -> list:
    accounts = []
    try:
        info = client.get_information() or {}
        for a in info.get("accounts", []):
            iban = a.get("iban") or ""
            acc_num = a.get("account_number") or ""
            sub_num = a.get("subaccount_number") or ""
            bank_id = a.get("bank_identifier")
            blz = getattr(bank_id, "bank_code", str(bank_id or ""))
            bic = a.get("bic") or ""
            if iban or acc_num:
                accounts.append(SEPAAccount(
                    iban=iban,
                    bic=bic,
                    accountnumber=acc_num,
                    subaccount=sub_num,
                    blz=blz
                ))
    except Exception as e:
        logger.warning("FinTS: Konten konnten nicht aus BPD extrahiert werden: %s", e)
    return accounts

from .database import get_db, generate_tx_hash
from .rule_engine import apply_rules_to_tx, apply_recurring_rules_to_tx, match_payee

# Obfuskierter Build-Token (verhindert Klartext-Sichtung im Quellcode/Binary)
_INTERNAL_PID_TOKEN = "JAKe@&|V9=Ll4ku)?0qRO%2p<+A0XVIR"
_INTERNAL_PID_MASK = (0x7A, 0x3F, 0x91, 0x5C, 0xE2, 0x18, 0x4D, 0x89)

def get_product_id() -> str:
    """
    Ermittelt die FinTS-Produkt-ID:
    1. Umgebungsvariable FINTS_PRODUCT_ID (für Entwickler / eigene Registrierungen)
    2. Deobfuskierter interner Token für ausgelieferte Builds
    """
    env_id = os.environ.get("FINTS_PRODUCT_ID")
    if env_id and env_id.strip():
        return env_id.strip()
    if _INTERNAL_PID_TOKEN:
        try:
            raw = base64.b85decode(_INTERNAL_PID_TOKEN.encode("ascii"))
            return bytes([b ^ _INTERNAL_PID_MASK[i % len(_INTERNAL_PID_MASK)] for i, b in enumerate(raw)]).decode("utf-8")
        except Exception as e:
            logger.error("Fehler beim Auflösen der internen Produkt-ID: %s", e)
    return ""

PRODUCT_ID = get_product_id()
PRODUCT_VERSION = os.environ.get("FINTS_PRODUCT_VERSION", "1.0")

_SYNC_LOCK = threading.Lock()
SYNC_TASKS = {}


def get_encryption_key() -> bytes:
    env_key = os.environ.get("FINTS_SECRET_KEY")
    if env_key:
        return env_key.encode("utf-8") if isinstance(env_key, str) else env_key

    db_path = os.environ.get("DB_PATH", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "vaukash.db"))
    key_dir = os.path.dirname(os.path.abspath(db_path))
    key_file = os.path.join(key_dir, ".fints_secret.key")

    if os.path.exists(key_file):
        try:
            with open(key_file, "rb") as f:
                k = f.read().strip()
                if k:
                    return k
        except Exception as e:
            logger.warning("FinTS: Schlüsseldatei %s konnte nicht gelesen werden: %s", key_file, e)

    new_key = Fernet.generate_key()
    try:
        os.makedirs(key_dir, exist_ok=True)
        with open(key_file, "wb") as f:
            f.write(new_key)
        try:
            os.chmod(key_file, 0o600)
        except Exception:
            pass
    except Exception as e:
        logger.warning("FinTS: Schlüsseldatei %s konnte nicht geschrieben werden: %s", key_file, e)
    return new_key


def encrypt_pin(pin: str) -> str:
    if not pin:
        return ""
    f = Fernet(get_encryption_key())
    return f.encrypt(pin.encode("utf-8")).decode("utf-8")


def decrypt_pin(pin_enc: str) -> str:
    if not pin_enc:
        return ""
    try:
        f = Fernet(get_encryption_key())
        return f.decrypt(pin_enc.encode("utf-8")).decode("utf-8")
    except InvalidToken:
        raise ValueError("Gespeicherte PIN konnte nicht entschlüsselt werden. Bitte PIN in den Kontoeinstellungen neu eingeben.")
    except Exception as e:
        raise ValueError(f"Fehler beim Entschlüsseln der PIN: {e}")


IBAN_LENGTHS = {
    'DE': 22, 'AT': 20, 'CH': 21, 'LU': 20, 'FR': 27, 'IT': 27,
    'ES': 24, 'NL': 18, 'BE': 16, 'GB': 22, 'PL': 28, 'PT': 25,
    'CZ': 24, 'SK': 24, 'DK': 18, 'SE': 24, 'NO': 15, 'FI': 18,
    'IE': 22, 'LI': 21
}


def clean_payee_iban(payee: str) -> str:
    """
    Strips counterparty IBAN if prepended to payee name by bank MT940 export.
    """
    if not payee:
        return ""
    p = str(payee).strip()
    m = re.match(r"^([A-Z]{2}\d{2})", p)
    if m:
        country = m.group(1)[:2]
        length = IBAN_LENGTHS.get(country, 22)
        if len(p) > length:
            iban_candidate = p[:length]
            rest = p[length:].strip()
            if re.match(r"^[A-Z]{2}\d{2}[A-Z0-9]{" + str(length - 4) + r"}$", iban_candidate) and rest:
                return rest
    return p


def extract_tx_fields(tx):
    d = tx.data if hasattr(tx, "data") else (tx if isinstance(tx, dict) else {})

    dt = d.get("entry_date") or d.get("date") or d.get("booking_date") or d.get("value_date")
    if isinstance(dt, (date, datetime)):
        date_str = dt.strftime("%Y-%m-%d")
    elif isinstance(dt, str):
        date_str = dt[:10]
    else:
        date_str = datetime.today().strftime("%Y-%m-%d")

    amt_val = d.get("amount")
    if hasattr(amt_val, "amount"):
        amount = float(amt_val.amount)
    elif amt_val is not None:
        try:
            amount = float(amt_val)
        except (ValueError, TypeError):
            amount = 0.0
    else:
        amount = 0.0

    payee = (
        d.get("applicant_name")
        or d.get("remote_name")
        or d.get("name")
        or d.get("recipient_name")
        or d.get("partner_name")
        or ""
    )
    if isinstance(payee, list):
        payee = " ".join(str(p) for p in payee if p)
    payee = clean_payee_iban(str(payee or "").strip())

    purpose = (
        d.get("purpose")
        or d.get("description")
        or d.get("posting_text")
        or d.get("remittance_info")
        or ""
    )
    if isinstance(purpose, list):
        purpose = " ".join(str(p) for p in purpose if p)
    purpose = str(purpose or "").strip()

    return date_str, amount, payee, purpose


def build_fints_client(blz: str, user_id: str, pin: str, server: str, secfunc: str = None, tan_medium: str = None, from_data: bytes = None, timeout: tuple = (10, 30)):
    server_clean = str(server).strip()
    blz_clean = str(blz).strip()
    user_clean = str(user_id).strip()

    logger.info(
        "FinTS: Initialisiere Client für BLZ '%s' an Server-URL '%s' (Benutzerkennung: '%s', Cache: %s)",
        blz_clean, server_clean, user_clean, "vorhanden" if from_data else "nein"
    )

    kwargs = {
        "bank_identifier": blz_clean,
        "user_id": user_clean,
        "pin": str(pin).strip(),
        "server": server_clean,
        "product_id": PRODUCT_ID,
        "product_version": PRODUCT_VERSION,
    }
    if from_data:
        try:
            client = FinTS3PinTanClient(from_data=from_data, **kwargs)
        except Exception as e:
            logger.warning(f"FinTS3PinTanClient(from_data=...) fehlgeschlagen, Initialisierung ohne Cache: {e}")
            client = FinTS3PinTanClient(**kwargs)
    else:
        client = FinTS3PinTanClient(**kwargs)

    # Set network timeout on the requests session to avoid indefinite hangs
    if hasattr(client, "connection") and hasattr(client.connection, "session"):
        orig_request = client.connection.session.request
        def request_with_timeout(*args, **req_kwargs):
            req_kwargs.setdefault("timeout", timeout)
            method = args[0] if len(args) > 0 else req_kwargs.get("method", "POST")
            req_url = args[1] if len(args) > 1 else req_kwargs.get("url", server_clean)
            logger.info("FinTS: HTTPS-Verbindung zu Bank-URL [%s]: %s", method, req_url)
            return orig_request(*args, **req_kwargs)
        client.connection.session.request = request_with_timeout

    mechs = client.get_tan_mechanisms()
    if mechs:
        chosen = pick_best_tan_mechanism(mechs, preferred=secfunc)
        if chosen:
            try:
                client.set_tan_mechanism(chosen)
                logger.info("FinTS: Vorausgewähltes TAN-Verfahren gesetzt: %s", chosen)
            except Exception as e:
                logger.warning(f"set_tan_mechanism({chosen}) fehlgeschlagen: {e}")
    elif secfunc:
        try:
            client.set_tan_mechanism(str(secfunc).strip())
            logger.info("FinTS: Konfiguriertes TAN-Verfahren gesetzt: %s", secfunc)
        except Exception as e:
            logger.warning(f"set_tan_mechanism({secfunc}) fehlgeschlagen: {e}")

    if tan_medium:
        try:
            client.set_tan_medium(str(tan_medium).strip())
            logger.info("FinTS: TAN-Medium gesetzt: %s", tan_medium)
        except Exception as e:
            logger.warning(f"set_tan_medium({tan_medium}) fehlgeschlagen: {e}")
    return client


def discover_bank_info(blz: str, user_id: str, pin: str, server: str, from_data: bytes = None):
    logger.info("FinTS Discovery: Starte Bank-Erkennung für BLZ '%s' an Server-URL '%s' (Benutzer: '%s')", blz, server, user_id)
    client = build_fints_client(blz, user_id, pin, server, from_data=from_data)
    mechs = client.get_tan_mechanisms()
    if not mechs:
        try:
            logger.info("FinTS Discovery: Rufe verfügbare TAN-Verfahren von Bank-URL '%s' ab...", server)
            client.fetch_tan_mechanisms()
            mechs = client.get_tan_mechanisms()
        except (FinTSClientPINError, FinTSClientTemporaryAuthError) as e:
            err_msg = enrich_fints_error(e, client)
            logger.error("FinTS Discovery: Authentifizierungsfehler an Bank-URL '%s': %s", server, err_msg)
            return {"error": err_msg}
        except FinTSConnectionError as e:
            err_msg = enrich_fints_error(e, client)
            logger.error("FinTS Discovery: Verbindungsfehler zu Bank-URL '%s': %s", server, err_msg)
            return {"error": f"Verbindung zur Bank fehlgeschlagen (Timeout oder Server nicht erreichbar): {err_msg}"}
        except Exception as e:
            err_msg = enrich_fints_error(e, client)
            logger.error("FinTS Discovery: Unerwarteter Fehler an Bank-URL '%s': %s", server, err_msg)
            return {"error": f"Verbindung zur Bank fehlgeschlagen: {err_msg}"}

    if mechs:
        best_mech = pick_best_tan_mechanism(mechs)
        if best_mech:
            try:
                client.set_tan_mechanism(best_mech)
            except Exception as e:
                logger.warning(f"Hinweis bei set_tan_mechanism in discover: {e}")

    secfuncs = []
    try:
        for func_id, param in (mechs or {}).items():
            name = getattr(param, "name", str(func_id))
            tech_id = getattr(param, "tech_id", "")
            process = getattr(param, "tan_process", "")
            is_decoupled = process == "S" or "push" in name.lower() or "decoupled" in name.lower()
            secfuncs.append({
                "id": str(func_id),
                "name": name,
                "tech_id": tech_id,
                "decoupled": is_decoupled,
            })
        logger.info("FinTS Discovery: %d TAN-Verfahren ermittelt: %s", len(secfuncs), [f"{m['id']} ({m['name']})" for m in secfuncs])
    except Exception as e:
        logger.warning(f"Fehler bei get_tan_mechanisms: {e}")

    tan_media = []
    try:
        _, media_list = client.get_tan_media()
        for m in media_list:
            tan_media.append({
                "name": getattr(m, "tan_medium_name", str(m)),
                "phone": getattr(m, "phone_number", ""),
                "status": getattr(m, "status", ""),
            })
        if tan_media:
            logger.info("FinTS Discovery: %d TAN-Medium/Medien gefunden: %s", len(tan_media), [m['name'] for m in tan_media])
    except Exception as e:
        logger.warning(f"Hinweis bei get_tan_media: {e}")

    sepa_accounts = []
    # 1. First check if accounts are already present in client info (UPD cache)
    for acc in _get_sepa_accounts_from_info(client):
        sepa_accounts.append({
            "iban": getattr(acc, "iban", ""),
            "bic": getattr(acc, "bic", ""),
            "accountnumber": getattr(acc, "accountnumber", ""),
            "subaccount": getattr(acc, "subaccount", ""),
            "blz": getattr(acc, "blz", ""),
        })

    # 2. If no accounts yet, try to fetch within client dialog if not requiring interactive TAN
    if not sepa_accounts:
        try:
            logger.info("FinTS Discovery: Rufe SEPA-Konten über Dialog von Bank-URL '%s' ab...", server)
            with client:
                if not isinstance(client.init_tan_response, NeedTANResponse):
                    acc_resp = client.get_sepa_accounts()
                    if isinstance(acc_resp, list):
                        for acc in acc_resp:
                            sepa_accounts.append({
                                "iban": getattr(acc, "iban", ""),
                                "bic": getattr(acc, "bic", ""),
                                "accountnumber": getattr(acc, "accountnumber", ""),
                                "subaccount": getattr(acc, "subaccount", ""),
                                "blz": getattr(acc, "blz", ""),
                            })
        except Exception as e:
            logger.warning(f"Hinweis bei get_sepa_accounts: {e}")
            for acc in _get_sepa_accounts_from_info(client):
                sepa_accounts.append({
                    "iban": getattr(acc, "iban", ""),
                    "bic": getattr(acc, "bic", ""),
                    "accountnumber": getattr(acc, "accountnumber", ""),
                    "subaccount": getattr(acc, "subaccount", ""),
                    "blz": getattr(acc, "blz", ""),
                })

    logger.info("FinTS Discovery für Bank-URL '%s' beendet: %d Konto/Konten gefunden (%s)",
                server, len(sepa_accounts), [a['iban'] for a in sepa_accounts if a.get('iban')])

    fints_data_blob = None
    try:
        fints_data_blob = client.deconstruct(including_private=True)
    except Exception as e:
        logger.warning(f"Fehler beim Serialisieren des FinTS-Clients während Discovery: {e}")

    return {
        "secfuncs": secfuncs,
        "tan_media": tan_media,
        "accounts": sepa_accounts,
        "fints_data": fints_data_blob,
    }


def handle_tan_challenge(task, client, challenge_resp, max_wait_sec=120):
    server_url = getattr(client, "server", "Bank-Server")
    logger.info(
        "FinTS: Authentifizierungsanforderung von Bank-URL '%s' (pushTAN/entkoppelt: %s): %s",
        server_url,
        bool(challenge_resp.decoupled),
        challenge_resp.challenge or "Bestätigung erforderlich"
    )

    matrix_b64 = None
    if getattr(challenge_resp, "challenge_matrix", None):
        try:
            mat = challenge_resp.challenge_matrix
            if isinstance(mat, tuple) and len(mat) >= 2:
                mime, raw = mat[0], mat[1]
                matrix_b64 = f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"
        except Exception:
            pass

    with _SYNC_LOCK:
        task["status"] = "waiting_tan"
        task["challenge"] = {
            "text": challenge_resp.challenge or "Bitte bestätigen Sie den Auftrag.",
            "html": getattr(challenge_resp, "challenge_html", None),
            "matrix": matrix_b64,
            "decoupled": bool(challenge_resp.decoupled),
        }
        if challenge_resp.decoupled:
            task["message"] = "Bitte bestätigen Sie den Auftrag in Ihrer Banking-App (pushTAN)..."
        else:
            task["message"] = challenge_resp.challenge or "Bitte geben Sie die TAN ein."

    if challenge_resp.decoupled:
        logger.info("FinTS: Warte auf pushTAN-Freigabe in Banking-App an Server-URL '%s' (Polling alle 2,5s, Max: %ds)...", server_url, max_wait_sec)
        start_time = time.time()
        poll_count = 0
        while time.time() - start_time < max_wait_sec:
            if task["cancel_event"].is_set():
                logger.info("FinTS: pushTAN-Warteschleife durch Benutzer abgebrochen.")
                raise Exception("Synchronisation durch Benutzer abgebrochen.")
            time.sleep(2.5)
            poll_count += 1
            if poll_count % 6 == 0:
                elapsed = int(time.time() - start_time)
                logger.info("FinTS: Warte weiterhin auf pushTAN-Freigabe (%d s / %d s)...", elapsed, max_wait_sec)
            try:
                resp = client.send_tan(challenge_resp, "")
                if isinstance(resp, NeedTANResponse):
                    continue
                logger.info("FinTS: pushTAN-Freigabe an Server-URL '%s' erfolgreich bestätigt!", server_url)
                return resp
            except Exception as e:
                err_msg = str(e)
                if "3956" in err_msg:
                    continue
                logger.warning("FinTS: Fehler bei pushTAN-Statusprüfung an '%s': %s", server_url, e)
                raise
        logger.warning("FinTS: Zeitüberschreitung beim Warten auf pushTAN-Freigabe an Server-URL '%s'.", server_url)
        raise Exception("Zeitüberschreitung: pushTAN wurde nicht rechtzeitig in der Banking-App bestätigt.")
    else:
        logger.info("FinTS: Warte auf manuelle TAN-Eingabe durch den Benutzer im Dialog (Max: %ds)...", max_wait_sec)
        task["event"].clear()
        if not task["event"].wait(timeout=max_wait_sec):
            logger.warning("FinTS: Zeitüberschreitung bei der TAN-Eingabe an Server-URL '%s'.", server_url)
            raise Exception("Zeitüberschreitung bei der TAN-Eingabe.")
        if task["cancel_event"].is_set():
            logger.info("FinTS: Synchronisation während TAN-Eingabe abgebrochen.")
            raise Exception("Synchronisation durch Benutzer abgebrochen.")
        tan_value = task.get("tan_input", "")
        logger.info("FinTS: Manuelle TAN empfangen, sende an Server-URL '%s'...", server_url)
        return client.send_tan(challenge_resp, tan_value)


def run_sync_thread(task_id: str, account_id: int, pin: str, days: int, conn_factory=None, on_finish=None):
    task = SYNC_TASKS.get(task_id)
    if not task:
        return

    should_close_conn = True
    try:
        if conn_factory:
            conn = conn_factory()
            should_close_conn = False
        else:
            conn = get_db()
        cur = conn.cursor()
        cur.execute("SELECT * FROM accounts WHERE id = ?", (account_id,))
        acc_row = cur.fetchone()
        if not acc_row:
            raise Exception(f"Konto ID {account_id} nicht gefunden.")

        blz = acc_row["fints_blz"]
        server = acc_row["fints_server"]
        user_id = acc_row["fints_user_id"]
        secfunc = acc_row["fints_secfunc"]
        tan_medium = acc_row["fints_tan_medium"]
        configured_iban = (acc_row["fints_iban"] or "").replace(" ", "").upper()
        fints_data = acc_row["fints_data"]

        if not blz or not server or not user_id:
            raise Exception("FinTS-Konfiguration unvollständig (BLZ, Server oder Benutzerkennung fehlt).")

        effective_pin = pin
        if not effective_pin:
            pin_enc = acc_row["fints_pin_enc"]
            if pin_enc:
                effective_pin = decrypt_pin(pin_enc)
        if not effective_pin:
            raise Exception("Keine PIN übergeben oder gespeichert.")

        with _SYNC_LOCK:
            task["status"] = "running"
            task["message"] = "Verbindung zur Bank wird aufgebaut..."
            task["progress"] = 15

        logger.info(
            "FinTS-Synchronisation gestartet für Konto '%s' (ID: %s, BLZ: %s, Server-URL: %s, Zeitraum: %d Tage, IBAN: %s)",
            acc_row['name'], account_id, blz, server, days, configured_iban or "automatisch"
        )

        client = build_fints_client(blz, user_id, effective_pin, server, secfunc, tan_medium, from_data=fints_data)

        mechs = client.get_tan_mechanisms()
        if not mechs:
            with _SYNC_LOCK:
                task["message"] = "Sicherheitsverfahren der Bank werden abgefragt..."
                task["progress"] = 25
            try:
                client.fetch_tan_mechanisms()
                mechs = client.get_tan_mechanisms()
            except (FinTSClientPINError, FinTSClientTemporaryAuthError) as e:
                raise e
            except FinTSConnectionError as e:
                raise Exception(f"Verbindung zur Bank fehlgeschlagen (Timeout oder Server nicht erreichbar): {e}") from e
            except Exception as e:
                logger.warning(f"fetch_tan_mechanisms Hinweis: {e}")
                mechs = client.get_tan_mechanisms()

        chosen_func = pick_best_tan_mechanism(mechs, preferred=secfunc)
        if chosen_func:
            secfunc = chosen_func
            client.set_tan_mechanism(chosen_func)
            if str(acc_row["fints_secfunc"] or "") != chosen_func:
                cur.execute("UPDATE accounts SET fints_secfunc = ? WHERE id = ?", (chosen_func, account_id))
                conn.commit()

        with _SYNC_LOCK:
            task["message"] = "Dialog mit Bank wird initialisiert..."
            task["progress"] = 35

        with client:
            # Check if dialog initialization triggered a TAN requirement (e.g. decoupled pushTAN return code 3955)
            if isinstance(client.init_tan_response, NeedTANResponse):
                client.init_tan_response = handle_tan_challenge(task, client, client.init_tan_response)

            with _SYNC_LOCK:
                task["message"] = "Kontoinformationen werden abgerufen..."
                task["progress"] = 45

            sepa_accounts_resp = None
            info_accs = _get_sepa_accounts_from_info(client)
            if info_accs:
                if configured_iban:
                    for sa in info_accs:
                        if (getattr(sa, "iban", "") or "").replace(" ", "").upper() == configured_iban:
                            sepa_accounts_resp = info_accs
                            break
                else:
                    sepa_accounts_resp = info_accs

            if not sepa_accounts_resp:
                sepa_accounts_resp = client.get_sepa_accounts()
                if isinstance(sepa_accounts_resp, NeedTANResponse):
                    sepa_accounts_resp = handle_tan_challenge(task, client, sepa_accounts_resp)

            if not isinstance(sepa_accounts_resp, list) or not sepa_accounts_resp:
                sepa_accounts_resp = _get_sepa_accounts_from_info(client)

            if not isinstance(sepa_accounts_resp, list) or not sepa_accounts_resp:
                raise Exception("Keine SEPA-Konten von der Bank zurückgemeldet.")

            selected_acc = None
            if configured_iban:
                for sa in sepa_accounts_resp:
                    if (getattr(sa, "iban", "") or "").replace(" ", "").upper() == configured_iban:
                        selected_acc = sa
                        break
            if not selected_acc:
                selected_acc = sepa_accounts_resp[0]
                if not configured_iban and getattr(selected_acc, "iban", None):
                    cur.execute("UPDATE accounts SET fints_iban = ? WHERE id = ?", (selected_acc.iban, account_id))
                    conn.commit()

            with _SYNC_LOCK:
                task["status"] = "running"
                task["message"] = "Umsätze werden heruntergeladen..."
                task["progress"] = 65

            start_date = date.today() - timedelta(days=max(1, int(days)))
            end_date = date.today()

            logger.info("FinTS: Fordere Umsätze für IBAN '%s' im Zeitraum %s bis %s an...", getattr(selected_acc, "iban", "unbekannt"), start_date, end_date)
            tx_resp = client.get_transactions(selected_acc, start_date=start_date, end_date=end_date)
            if isinstance(tx_resp, NeedTANResponse):
                tx_resp = handle_tan_challenge(task, client, tx_resp)

            raw_tx_list = tx_resp if isinstance(tx_resp, list) else []
            logger.info("FinTS: %d Rohumsätze von Server-URL '%s' empfangen", len(raw_tx_list), server)

            try:
                latest_data = client.deconstruct(including_private=True)
                cur.execute("UPDATE accounts SET fints_data = ? WHERE id = ?", (latest_data, account_id))
                conn.commit()
            except Exception as e:
                logger.warning(f"Fehler beim Speichern des aktualisierten FinTS-Client-Status: {e}")

        with _SYNC_LOCK:
            task["status"] = "running"
            task["message"] = f"{len(raw_tx_list)} Umsätze empfangen, werden verarbeitet..."
            task["progress"] = 80

        cur.execute("SELECT id, date, amount, payee, purpose, hash FROM transactions WHERE account_id = ?", (account_id,))
        existing_hashes = set()
        for r in cur.fetchall():
            if r["hash"]:
                existing_hashes.add(r["hash"])
            h = generate_tx_hash(account_id, r["date"], r["amount"], r["payee"], r["purpose"])
            existing_hashes.add(h)

        # Include original hashes from split transactions to avoid re-importing the original
        cur.execute("SELECT original_hash FROM split_originals WHERE account_id = ?", (account_id,))
        for r in cur.fetchall():
            if r["original_hash"]:
                existing_hashes.add(r["original_hash"])

        imported = 0
        duplicates = 0
        categorized = 0

        with conn:
            for tx_item in raw_tx_list:
                date_val, amount, payee, purpose = extract_tx_fields(tx_item)
                if amount == 0.0 and not payee and not purpose:
                    continue

                tx_hash = generate_tx_hash(account_id, date_val, amount, payee, purpose)
                if tx_hash in existing_hashes:
                    duplicates += 1
                    continue

                category_id, is_transfer, label_ids, transfer_account_id, create_counterpart = apply_rules_to_tx(
                    conn, amount, date_val, payee, purpose
                )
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
                """, (
                    account_id, date_val, amount, payee, purpose,
                    category_id, is_transfer, transfer_account_id if is_transfer else None,
                    is_rec, rec_interval, tx_hash, payee_id
                ))
                new_tx_id = cur.lastrowid
                existing_hashes.add(tx_hash)

                if is_transfer and transfer_account_id and create_counterpart and int(transfer_account_id) != int(account_id):
                    counter_amount = -amount
                    counter_hash = generate_tx_hash(transfer_account_id, date_val, counter_amount, payee, purpose)
                    try:
                        cur.execute("""
                            INSERT INTO transactions (account_id, date, amount, payee, purpose, category_id, is_transfer, transfer_account_id, transfer_tx_id, is_recurring, recurrence_interval, hash, payee_id)
                            VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
                        """, (
                            transfer_account_id, date_val, counter_amount, payee, purpose,
                            category_id, account_id, new_tx_id, is_rec, rec_interval, counter_hash, payee_id
                        ))
                        counter_id = cur.lastrowid
                        cur.execute("UPDATE transactions SET transfer_tx_id = ? WHERE id = ?", (counter_id, new_tx_id))
                        existing_hashes.add(counter_hash)
                    except Exception:
                        pass

                for lid in label_ids:
                    cur.execute("INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)", (new_tx_id, lid))

                imported += 1

            cur.execute("UPDATE accounts SET fints_last_sync = CURRENT_TIMESTAMP WHERE id = ?", (account_id,))
            conn.commit()

        with _SYNC_LOCK:
            task["status"] = "completed"
            task["progress"] = 100
            task["message"] = f"Erfolgreich abgeschlossen: {imported} importiert, {duplicates} Duplikate übersprungen."
            task["result"] = {
                "imported": imported,
                "duplicates": duplicates,
                "categorized": categorized,
                "total_fetched": len(raw_tx_list),
            }

        logger.info(f"FinTS-Synchronisation für Konto '{acc_row['name']}' (ID: {account_id}) erfolgreich abgeschlossen: {imported} importiert, {duplicates} übersprungen, {categorized} kategorisiert.")

    except Exception as e:
        client_ref = locals().get('client')
        err_msg = enrich_fints_error(e, client_ref)
        logger.error(f"FinTS-Synchronisation für Konto {account_id} fehlgeschlagen: {err_msg}")
        try:
            if client_ref:
                data = client_ref.deconstruct(including_private=True)
                if data:
                    cur.execute("UPDATE accounts SET fints_data = ? WHERE id = ?", (data, account_id))
                    conn.commit()
        except Exception as deconstruct_err:
            logger.warning(f"Fehler beim Speichern des FinTS-Status nach Abbruch: {deconstruct_err}")
        with _SYNC_LOCK:
            task["status"] = "failed"
            task["error"] = err_msg
            task["message"] = f"Fehler bei Synchronisation: {err_msg}"
    finally:
        if on_finish:
            try:
                on_finish()
            except Exception as e:
                logger.warning(f"Fehler in on_finish callback: {e}")
        if should_close_conn:
            try:
                conn.close()
            except Exception:
                pass


def start_sync_task(account_id: int, pin: str = None, days: int = 90, save_pin: bool = False, conn=None, conn_factory=None, on_finish=None):
    if save_pin and pin:
        should_close = False
        active_conn = conn
        if not active_conn:
            active_conn = conn_factory() if conn_factory else get_db()
            should_close = not bool(conn_factory)
        try:
            cur = active_conn.cursor()
            cur.execute("UPDATE accounts SET fints_pin_enc = ? WHERE id = ?", (encrypt_pin(pin), account_id))
            active_conn.commit()
        finally:
            if should_close:
                active_conn.close()

    task_id = str(uuid.uuid4())
    task = {
        "id": task_id,
        "account_id": account_id,
        "status": "starting",
        "progress": 5,
        "message": "Synchronisation wird initialisiert...",
        "error": None,
        "challenge": None,
        "result": None,
        "event": threading.Event(),
        "cancel_event": threading.Event(),
        "tan_input": "",
        "created_at": time.time(),
    }

    with _SYNC_LOCK:
        cutoff = time.time() - 3600
        to_del = [tid for tid, t in SYNC_TASKS.items() if t.get("created_at", 0) < cutoff]
        for tid in to_del:
            del SYNC_TASKS[tid]
        SYNC_TASKS[task_id] = task

    t = threading.Thread(target=run_sync_thread, args=(task_id, account_id, pin, days, conn_factory, on_finish), daemon=True)
    t.start()
    return task_id


def get_sync_status(task_id: str):
    with _SYNC_LOCK:
        task = SYNC_TASKS.get(task_id)
        if not task:
            return {"error": "Aufgabe nicht gefunden oder abgelaufen"}
        return {
            "task_id": task["id"],
            "account_id": task["account_id"],
            "status": task["status"],
            "progress": task.get("progress", 0),
            "message": task.get("message", ""),
            "error": task.get("error"),
            "challenge": task.get("challenge"),
            "result": task.get("result"),
        }


def submit_tan(task_id: str, tan: str):
    with _SYNC_LOCK:
        task = SYNC_TASKS.get(task_id)
        if not task:
            return False, "Aufgabe nicht gefunden"
        if task["status"] != "waiting_tan":
            return False, "Aktuell wird keine TAN erwartet"
        task["tan_input"] = str(tan).strip()
        task["event"].set()
        task["status"] = "running"
        task["message"] = "TAN übermittelt, wird geprüft..."
        return True, "TAN übermittelt"


def cancel_sync(task_id: str):
    with _SYNC_LOCK:
        task = SYNC_TASKS.get(task_id)
        if not task:
            return False, "Aufgabe nicht gefunden"
        task["cancel_event"].set()
        task["event"].set()
        task["status"] = "cancelled"
        task["message"] = "Vorgang abgebrochen"
        return True, "Abgebrochen"
