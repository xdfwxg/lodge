//! 输入组端点：只做请求解析和错误映射；物化在 `inputs.rs`。

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use serde::Deserialize;
use serde_json::Value;

use super::{fail, ApiError};
use crate::inputs::{self, InputError, MaterializeFile};
use crate::state::App;

#[derive(Deserialize)]
pub struct MaterializeBody {
    #[serde(rename = "groupId")]
    group_id: String,
    files: Vec<MaterializeFile>,
}

pub async fn materialize(
    State(app): State<Arc<App>>,
    Json(body): Json<MaterializeBody>,
) -> Result<Json<Value>, ApiError> {
    inputs::materialize(&app.store, &body.group_id, &body.files)
        .map(Json)
        .map_err(input_error)
}

pub async fn delete(
    State(app): State<Arc<App>>,
    Path(group_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    inputs::delete(&app.store, &group_id).map(Json).map_err(input_error)
}

fn input_error(error: InputError) -> ApiError {
    match error {
        InputError::BadRequest(message) => fail(StatusCode::BAD_REQUEST, &message),
        InputError::NotFound(message) => fail(StatusCode::NOT_FOUND, &message),
        InputError::Conflict(message) => fail(StatusCode::CONFLICT, &message),
        InputError::Internal(message) => {
            eprintln!("lodge-base-slice: 输入组错误: {message}");
            fail(StatusCode::INTERNAL_SERVER_ERROR, "输入没有准备好；稍后再试。")
        }
    }
}
