"""Brief Telegram controls without account, inbox or delivery details."""


def _time_left(seconds: float) -> str:
    if seconds < 60:
        return "Less than a minute left in this session."
    hours, minutes = divmod(round(min(seconds, 12 * 3600) / 60), 60)
    if hours and minutes:
        duration = f"{hours} h {minutes} min"
    else:
        duration = f"{hours} h" if hours else f"{minutes} min"
    return f"About {duration} left in this session."


def alert_notice(command: str, paused: bool, replies: bool, seconds_left: float) -> str:
    """Describe the state at send time, before Telegram confirms a resume."""
    if command not in ("/status", "/pause", "/resume"):
        return ""
    if not seconds_left > 0:
        return "This session has ended."
    if command == "/status":
        state = "Alerts paused." if paused else "Alerts active."
        mode = "Replies on." if replies else "Replies off."
        switch = "/resume for new results only" if paused else "/pause to silence alerts"
        return f"{state} {mode} {_time_left(seconds_left)} Use {switch} or /stop to disconnect."
    if command == "/resume" and paused:
        return ("Resuming alerts. Once Telegram confirms this message, you'll get new results only. "
                "Missed results stay in From Hex. Send /status to check.")
    if paused:
        actions = ("Ratings and replies still work on unexpired alerts." if replies
                   else "Ratings still work on unexpired alerts. Replies off.")
        return (f"Alerts paused. You're still paired. {actions} From Hex is unchanged. "
                "Use /resume to skip missed alerts and get new results only.")
    return "Alerts active. Pending alerts are unchanged. Use /pause to silence alerts or /stop to disconnect."
