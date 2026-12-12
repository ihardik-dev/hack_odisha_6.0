import os
from collections.abc import AsyncIterator
from typing import Annotated, TypeVar

import httpx
from fastapi import Depends, HTTPException
from pydantic import BaseModel

URL = "https://api.prod.adaptionlabs.ai/api/v1/chat/completions"
Result = TypeVar("Result", bound=BaseModel)


async def provider_client() -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(timeout=httpx.Timeout(100, connect=15)) as client:
        yield client


Client = Annotated[httpx.AsyncClient, Depends(provider_client)]


def api_key(provider: str) -> str:
    name = f"{provider.upper()}_API_KEY"
    value = os.getenv(name, "").strip()
    if not value:
        raise HTTPException(503, f"Configure {name} on the server.")
    return value


async def request_json(client: httpx.AsyncClient, provider: str, method: str, url: str, **options) -> dict:
    try:
        response = await client.request(method, url, **options)
    except httpx.TimeoutException:
        raise HTTPException(504, f"{provider} timed out.") from None
    except httpx.RequestError:
        raise HTTPException(502, f"Could not reach {provider}.") from None

    status = response.status_code
    if status in (401, 402, 403):
        raise HTTPException(503, f"Check {provider} API credentials, access and balance ({status}).")
    if status == 429:
        raise HTTPException(429, f"{provider} is rate limited. Try again later.")
    if not response.is_success:
        raise HTTPException(502, f"{provider} request failed ({status}).")
    try:
        body = response.json()
        if isinstance(body, dict):
            return body
    except ValueError:
        pass
    raise HTTPException(502, f"{provider} returned an invalid response.")


async def structured_response(
    client: httpx.AsyncClient, prompt: str, content: str, name: str, model: type[Result],
    *, reasoning_effort: str | None = "none",
) -> Result:
    payload = {
        "model": os.getenv("ADAPTION_MODEL") or "qwen3.5-397b",
        "messages": [
            {"role": "system", "content": prompt},
            {"role": "user", "content": content},
        ],
        "response_format": {
            "type": "json_schema",
            "json_schema": {"name": name, "schema": model.model_json_schema(), "strict": True},
        },
    }
    if reasoning_effort is not None:
        payload["reasoning_effort"] = reasoning_effort
    result = await request_json(
        client, "Adaption", "POST", URL,
        headers={"Authorization": f"Bearer {api_key('Adaption')}"},
        json=payload,
    )
    try:
        choice = result["choices"][0]
        if choice.get("finish_reason") != "stop":
            raise ValueError
        return model.model_validate_json(choice["message"]["content"])
    except (KeyError, IndexError, TypeError, AttributeError, ValueError):
        raise HTTPException(502, f"Qwen returned incomplete or invalid {name.replace('_', ' ')} data.") from None
