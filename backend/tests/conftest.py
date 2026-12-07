import pytest

from .helpers import make_image_bytes


@pytest.fixture(autouse=True)
def mock_mode(monkeypatch):
    """Tests never call a paid API: force the canned mock stream."""
    monkeypatch.setenv("MOCK_MODE", "1")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    yield


@pytest.fixture(autouse=True)
def reset_sse_app_status():
    """sse-starlette keeps a module-level exit event bound to the first event
    loop; reset it so each async test gets a fresh one."""
    try:
        from sse_starlette.sse import AppStatus

        AppStatus.should_exit_event = None
    except Exception:
        pass
    yield


@pytest.fixture
def image_bytes():
    return make_image_bytes()
