//! SSE：hello + 回放 + 实时，按 seq 去重。

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::response::sse::{Event, Sse};

use crate::state::App;

pub async fn stream(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, std::convert::Infallible>>> {
    // `?threads=a,b`：只要这些线程的帧。订阅不写就照旧收整条火线。
    let threads = query.get("threads").map(|value| {
        value
            .split(',')
            .map(str::trim)
            .filter(|item| !item.is_empty())
            .map(str::to_string)
            .collect::<Vec<_>>()
    });
    app.events.clone().sse(headers, threads)
}
