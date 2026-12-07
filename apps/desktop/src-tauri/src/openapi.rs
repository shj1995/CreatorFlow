use serde_json::{json, Value};

pub fn openapi_document(port: u16) -> Value {
    json!({
        "openapi": "3.0.3",
        "info": {
            "title": "CreatorFlow (创流) Local API",
            "version": env!("CARGO_PKG_VERSION"),
            "description": "Local-first HTTP + WebSocket API powering the CreatorFlow macOS desktop studio, Chrome MV3 extension, and external creator pipeline integrations."
        },
        "servers": [
            {
                "url": format!("http://127.0.0.1:{port}"),
                "description": "Local CreatorFlow API server"
            }
        ],
        "components": {
            "securitySchemes": {
                "bearerAuth": {
                    "type": "http",
                    "scheme": "bearer",
                    "description": "Optional Bearer token configured in Settings (apiKey). Exempt on /api/v1/health and /api/v1/docs."
                }
            },
            "schemas": {
                "PlatformId": {
                    "type": "string",
                    "enum": ["bilibili", "douyin", "xiaohongshu", "channels", "kuaishou"]
                },
                "PublishStatus": {
                    "type": "string",
                    "enum": ["pending", "filled", "published", "failed"]
                },
                "WorkStatus": {
                    "type": "string",
                    "enum": ["draft", "ready", "partial", "published"]
                },
                "Chapter": {
                    "type": "object",
                    "required": ["time", "title"],
                    "properties": {
                        "time": { "type": "string", "example": "01:30" },
                        "title": { "type": "string", "example": "核心功能演示" }
                    }
                },
                "Work": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "externalId": { "type": "string", "nullable": true },
                        "status": { "$ref": "#/components/schemas/WorkStatus" },
                        "common": { "type": "object" },
                        "platforms": { "type": "object" },
                        "publishStates": { "type": "object" },
                        "notes": { "type": "string", "nullable": true },
                        "createdAt": { "type": "string", "format": "date-time" },
                        "updatedAt": { "type": "string", "format": "date-time" }
                    }
                },
                "TemplatePreset": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "name": { "type": "string" },
                        "description": { "type": "string" },
                        "tags": { "type": "array", "items": { "type": "string" } },
                        "descriptionFooter": { "type": "string" },
                        "defaultPlatforms": { "type": "object" },
                        "createdAt": { "type": "string", "format": "date-time" },
                        "updatedAt": { "type": "string", "format": "date-time" }
                    }
                },
                "FillReport": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "workId": { "type": "string" },
                        "platform": { "$ref": "#/components/schemas/PlatformId" },
                        "startedAt": { "type": "string", "format": "date-time" },
                        "finishedAt": { "type": "string", "format": "date-time" },
                        "successCount": { "type": "integer" },
                        "warningCount": { "type": "integer" },
                        "errorCount": { "type": "integer" },
                        "steps": { "type": "array", "items": { "type": "object" } }
                    }
                },
                "AppSettings": {
                    "type": "object",
                    "properties": {
                        "apiPort": { "type": "integer", "example": 28650 },
                        "apiKey": { "type": "string" },
                        "mediaDir": { "type": "string" },
                        "autoOpenTray": { "type": "boolean" },
                        "theme": { "type": "string", "enum": ["system", "light", "dark"] },
                        "minimizeToTrayOnClose": { "type": "boolean" },
                        "mediaLibrary": {
                            "type": "object",
                            "properties": {
                                "rootDir": { "type": "string" },
                                "storageMode": { "type": "string", "enum": ["copy", "move", "reference"] },
                                "folderStructure": { "type": "string", "enum": ["by_month_work", "by_work", "flat"] },
                                "cleanupOnDelete": { "type": "boolean" },
                                "autoProbeVideo": { "type": "boolean" },
                                "saveMetadataSidecar": { "type": "boolean" }
                            }
                        },
                        "publishingDefaults": {
                            "type": "object",
                            "properties": {
                                "tagPlacement": { "type": "string", "enum": ["append_newline", "append_inline"] },
                                "defaultIsOriginal": { "type": "boolean" },
                                "autoOpenPendingInBackground": { "type": "boolean" },
                                "defaultDispatchMode": { "type": "string", "enum": ["concurrent", "staggered"] },
                                "defaultStaggerSeconds": { "type": "integer", "minimum": 5, "maximum": 3600 }
                            }
                        },
                        "mcp": {
                            "type": "object",
                            "properties": {
                                "httpEnabled": { "type": "boolean" }
                            }
                        },
                        "externalApi": { "type": "object" },
                        "customSelectors": { "type": "object" }
                    }
                },
                "MediaLibraryStats": {
                    "type": "object",
                    "properties": {
                        "rootDir": { "type": "string" },
                        "exists": { "type": "boolean" },
                        "totalBytes": { "type": "integer" },
                        "videoCount": { "type": "integer" },
                        "coverCount": { "type": "integer" },
                        "workFolderCount": { "type": "integer" },
                        "dbBytes": { "type": "integer" },
                        "dbPath": { "type": "string" },
                        "mcpBinaryPath": { "type": "string", "nullable": true },
                        "mcpHttpUrl": { "type": "string" }
                    }
                }
            }
        },
        "security": [
            { "bearerAuth": [] }
        ],
        "paths": {
            "/api/v1/health": {
                "get": {
                    "summary": "Health & runtime capability check",
                    "security": [],
                    "responses": {
                        "200": { "description": "Server health metrics, ffmpeg/ffprobe availability, works count, WS clients" }
                    }
                }
            },
            "/api/v1/docs": {
                "get": {
                    "summary": "OpenAPI 3.0 specification JSON",
                    "security": [],
                    "responses": {
                        "200": { "description": "OpenAPI 3.0.3 document" }
                    }
                }
            },
            "/api/v1/works": {
                "get": {
                    "summary": "List works with search & filtering",
                    "parameters": [
                        { "name": "q", "in": "query", "schema": { "type": "string" } },
                        { "name": "status", "in": "query", "schema": { "type": "string" } },
                        { "name": "platform", "in": "query", "schema": { "$ref": "#/components/schemas/PlatformId" } },
                        { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 200 } },
                        { "name": "offset", "in": "query", "schema": { "type": "integer", "default": 0 } }
                    ],
                    "responses": {
                        "200": { "description": "{ items: Work[], total: number }" }
                    }
                },
                "post": {
                    "summary": "Create a new work",
                    "responses": {
                        "201": { "description": "Created Work" }
                    }
                }
            },
            "/api/v1/works/{id}": {
                "get": {
                    "summary": "Get work by ID",
                    "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "string" } }],
                    "responses": {
                        "200": { "description": "Work" },
                        "404": { "description": "Not found" }
                    }
                },
                "patch": {
                    "summary": "Update work metadata, platform overrides, or status",
                    "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "string" } }],
                    "responses": {
                        "200": { "description": "Updated Work" }
                    }
                },
                "delete": {
                    "summary": "Delete a work (optionally cleaning up managed media folder)",
                    "parameters": [
                        { "name": "id", "in": "path", "required": true, "schema": { "type": "string" } },
                        { "name": "cleanupMedia", "in": "query", "schema": { "type": "boolean" } }
                    ],
                    "responses": {
                        "200": { "description": "{ deleted: true, id }" }
                    }
                }
            },
            "/api/v1/works/{id}/duplicate": {
                "post": {
                    "summary": "Duplicate an existing work with reset publish states",
                    "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "string" } }],
                    "responses": {
                        "201": { "description": "Cloned Work" }
                    }
                }
            },
            "/api/v1/works/{id}/publish/{platform}": {
                "patch": {
                    "summary": "Update publish state for a specific platform and optionally persist a FillReport",
                    "parameters": [
                        { "name": "id", "in": "path", "required": true, "schema": { "type": "string" } },
                        { "name": "platform", "in": "path", "required": true, "schema": { "$ref": "#/components/schemas/PlatformId" } }
                    ],
                    "responses": {
                        "200": { "description": "Updated Work" }
                    }
                }
            },
            "/api/v1/works/{id}/asset/{kind}": {
                "get": {
                    "summary": "Zero-copy async asset streaming with HTTP Range (206 Partial Content) support",
                    "parameters": [
                        { "name": "id", "in": "path", "required": true, "schema": { "type": "string" } },
                        { "name": "kind", "in": "path", "required": true, "schema": { "type": "string", "enum": ["video", "cover_4x3", "cover_landscape", "cover_portrait"] } }
                    ],
                    "responses": {
                        "200": { "description": "Full file stream" },
                        "206": { "description": "Partial byte-range stream" },
                        "416": { "description": "Range Not Satisfiable" }
                    }
                }
            },
            "/api/v1/works/{id}/upload-asset/{kind}": {
                "post": {
                    "summary": "Upload multipart asset file or bind/copy a local path",
                    "parameters": [
                        { "name": "id", "in": "path", "required": true, "schema": { "type": "string" } },
                        { "name": "kind", "in": "path", "required": true, "schema": { "type": "string", "enum": ["video", "cover_4x3", "cover_landscape", "cover_portrait"] } }
                    ],
                    "responses": {
                        "200": { "description": "Bound/uploaded asset metadata and updated Work" }
                    }
                }
            },
            "/api/v1/templates": {
                "get": {
                    "summary": "List reusable metadata templates",
                    "responses": { "200": { "description": "Template list" } }
                },
                "post": {
                    "summary": "Create a template preset",
                    "responses": { "201": { "description": "Created TemplatePreset" } }
                }
            },
            "/api/v1/templates/{id}": {
                "patch": {
                    "summary": "Update a template preset",
                    "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "string" } }],
                    "responses": { "200": { "description": "Updated TemplatePreset" } }
                },
                "delete": {
                    "summary": "Delete a template preset",
                    "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "string" } }],
                    "responses": { "200": { "description": "{ deleted: true, id }" } }
                }
            },
            "/api/v1/logs": {
                "get": {
                    "summary": "List extension fill execution reports",
                    "parameters": [
                        { "name": "workId", "in": "query", "schema": { "type": "string" } },
                        { "name": "platform", "in": "query", "schema": { "$ref": "#/components/schemas/PlatformId" } },
                        { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 100 } }
                    ],
                    "responses": { "200": { "description": "FillReport list" } }
                },
                "post": {
                    "summary": "Store a fill execution report",
                    "responses": { "201": { "description": "Saved FillReport" } }
                }
            },
            "/api/v1/settings": {
                "get": {
                    "summary": "Get application and integration settings",
                    "responses": { "200": { "description": "AppSettings" } }
                },
                "patch": {
                    "summary": "Update application settings",
                    "responses": { "200": { "description": "Updated AppSettings" } }
                }
            },
            "/api/v1/system/reveal": {
                "post": {
                    "summary": "Reveal a local media file in macOS Finder (open -R)",
                    "responses": { "200": { "description": "{ ok: true, path }" } }
                }
            },
            "/api/v1/system/probe-video": {
                "post": {
                    "summary": "Probe video metadata using local ffprobe",
                    "responses": { "200": { "description": "Duration, resolution, fps, size, codec, aspectRatio" } }
                }
            },
            "/api/v1/system/extract-frame": {
                "post": {
                    "summary": "Extract a cover JPG frame at a timestamp using local ffmpeg with optional 16:9 or 3:4 crop",
                    "responses": { "200": { "description": "{ coverPath, width, height }" } }
                }
            },
            "/api/v1/system/sync-external": {
                "post": {
                    "summary": "Fetch and upsert works from a configured external Web API",
                    "responses": { "200": { "description": "{ synced, created, updated, errors }" } }
                }
            },
            "/api/v1/system/media-stats": {
                "get": {
                    "summary": "Inspect managed media library disk statistics, DB size, and MCP endpoints",
                    "responses": { "200": { "description": "MediaLibraryStats" } }
                }
            },
            "/api/v1/system/open-dir": {
                "post": {
                    "summary": "Create (if needed) and open a directory in macOS Finder (defaults to managed media rootDir)",
                    "responses": { "200": { "description": "{ ok: true, path }" } }
                }
            },
            "/api/v1/system/pick-dir": {
                "post": {
                    "summary": "Open native macOS folder picker dialog to choose media library rootDir",
                    "responses": { "200": { "description": "{ cancelled: boolean, path: string | null }" } }
                }
            },
            "/api/v1/system/migrate-media": {
                "post": {
                    "summary": "Organize/import existing works' local media assets into the structured managed media library",
                    "responses": { "200": { "description": "{ migratedWorks, migratedFiles, skipped, errors }" } }
                }
            },
            "/api/v1/system/backup": {
                "get": {
                    "summary": "Export full JSON backup bundle (works, templates, settings)",
                    "responses": { "200": { "description": "BackupBundle" } }
                },
                "post": {
                    "summary": "Import a partial or full JSON backup bundle",
                    "responses": { "200": { "description": "{ worksImported, templatesImported, settingsUpdated }" } }
                }
            },
            "/mcp": {
                "post": {
                    "summary": "Streamable HTTP Model Context Protocol (MCP) JSON-RPC 2.0 endpoint (2025-03-26 / 2024-11-05)",
                    "responses": {
                        "200": { "description": "JSON-RPC 2.0 response" },
                        "202": { "description": "JSON-RPC notification accepted" },
                        "503": { "description": "HTTP MCP disabled in settings" }
                    }
                }
            },
            "/ws": {
                "get": {
                    "summary": "WebSocket event stream (work.created, work.updated, work.deleted, publish.updated, log.created, extension.heartbeat)",
                    "responses": { "101": { "description": "Switching Protocols" } }
                }
            }
        }
    })
}
