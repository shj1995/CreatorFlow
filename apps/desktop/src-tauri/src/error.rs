use axum::{
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Bad request: {0}")]
    BadRequest(String),

    #[error("Unauthorized: {0}")]
    Unauthorized(String),

    #[error("Forbidden: {0}")]
    Forbidden(String),

    #[error("Unsupported media type: {0}")]
    UnsupportedMediaType(String),

    #[error("Range not satisfiable")]
    RangeNotSatisfiable(u64),

    #[error("Service unavailable: {0}")]
    ServiceUnavailable(String),

    #[error("Database error: {0}")]
    Database(String),

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("External sync error: {0}")]
    External(String),

    #[error("Internal error: {0}")]
    Internal(String),
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        match err {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::NotFound("Resource not found".to_string())
            }
            other => AppError::Database(other.to_string()),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        match self {
            AppError::RangeNotSatisfiable(total_len) => {
                let mut res = (
                    StatusCode::RANGE_NOT_SATISFIABLE,
                    Json(json!({
                        "error": "Requested range not satisfiable",
                        "code": "RANGE_NOT_SATISFIABLE"
                    })),
                )
                    .into_response();
                if let Ok(val) = HeaderValue::from_str(&format!("bytes */{total_len}")) {
                    res.headers_mut().insert(header::CONTENT_RANGE, val);
                }
                res
            }
            other => {
                let (status, code) = match &other {
                    AppError::NotFound(_) => (StatusCode::NOT_FOUND, "NOT_FOUND"),
                    AppError::BadRequest(_) => (StatusCode::BAD_REQUEST, "BAD_REQUEST"),
                    AppError::Unauthorized(_) => (StatusCode::UNAUTHORIZED, "UNAUTHORIZED"),
                    AppError::Forbidden(_) => (StatusCode::FORBIDDEN, "FORBIDDEN"),
                    AppError::UnsupportedMediaType(_) => {
                        (StatusCode::UNSUPPORTED_MEDIA_TYPE, "UNSUPPORTED_MEDIA_TYPE")
                    }
                    AppError::ServiceUnavailable(_) => {
                        (StatusCode::SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE")
                    }
                    AppError::Database(_) => (StatusCode::INTERNAL_SERVER_ERROR, "DATABASE_ERROR"),
                    AppError::Io(_) => (StatusCode::INTERNAL_SERVER_ERROR, "IO_ERROR"),
                    AppError::External(_) => (StatusCode::BAD_GATEWAY, "EXTERNAL_API_ERROR"),
                    AppError::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"),
                    AppError::RangeNotSatisfiable(_) => unreachable!(),
                };

                (
                    status,
                    Json(json!({
                        "error": other.to_string(),
                        "code": code
                    })),
                )
                    .into_response()
            }
        }
    }
}

pub type AppResult<T> = Result<T, AppError>;
