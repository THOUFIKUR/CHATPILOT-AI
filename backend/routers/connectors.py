from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Optional, Dict, Any, List
from supabase import Client
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from services.connectors_service import connectors_service

router = APIRouter(prefix="/api/connectors", tags=["connectors"])

class StatusUpdateRequest(BaseModel):
    status: str

class ToggleConnectorRequest(BaseModel):
    enabled: bool

class AddMcpServerRequest(BaseModel):
    name: str
    transport: str = "stdio"
    command_or_url: str
    environment_variables: Optional[Dict[str, str]] = None

class ExecuteToolRequest(BaseModel):
    tool_name: str
    arguments: Dict[str, Any] = {}

@router.get("")
def get_connectors(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return connectors_service.list_connectors(owner_id=current_user.id)


@router.put("/{connector_id}/status")
def update_status(
    connector_id: str,
    req: StatusUpdateRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    try:
        return connectors_service.update_connector_status(
            connector_id,
            req.status,
            owner_id=current_user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/{connector_id}/toggle")
def toggle_connector(
    connector_id: str,
    req: ToggleConnectorRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    try:
        return connectors_service.toggle_connector(
            connector_id,
            req.enabled,
            owner_id=current_user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/{connector_id}/test")
async def test_connector(
    connector_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return await connectors_service.test_connector(
        connector_id,
        owner_id=current_user.id,
        db=db,
    )


@router.post("/mcp/add")
async def add_mcp_server(
    req: AddMcpServerRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return await connectors_service.add_mcp_server(
        name=req.name,
        transport=req.transport,
        command_or_url=req.command_or_url,
        env_vars=req.environment_variables or {},
        owner_id=current_user.id,
    )


@router.post("/execute")
async def execute_tool(
    req: ExecuteToolRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return await connectors_service.execute_tool(
        req.tool_name,
        req.arguments,
        owner_id=current_user.id,
        db=db,
    )
