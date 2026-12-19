//! Integration tests for the administration API.

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::auth::test_support::{body_json, create_user, test_state, test_state_with};
use crate::models::User;
use crate::state::{AppState, AuthContext};

fn admin_actor(user: &User) -> AuthContext {
    AuthContext {
        user_id: Some(user.id),
        username: Some(user.username.clone()),
        service_account_id: None,
        is_admin: true,
        ..AuthContext::default()
    }
}

fn actor(user: &User) -> AuthContext {
    AuthContext {
        user_id: Some(user.id),
        username: Some(user.username.clone()),
        service_account_id: None,
        is_admin: false,
        ..AuthContext::default()
    }
}

async fn harness() -> (tempfile::TempDir, AppState, Router) {
    let (dir, state) = test_state().await;
    let app = crate::routes::build(state.clone());
    (dir, state, app)
}

async fn call(
    app: &Router,
    method: Method,
    uri: &str,
    actor: Option<AuthContext>,
    body: Option<Value>,
) -> axum::response::Response {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(actor) = actor {
        builder = builder.extension(actor);
    }
    let request = match body {
        Some(value) => builder
            .header("content-type", "application/json")
            .body(Body::from(value.to_string()))
            .expect("request"),
        None => builder.body(Body::empty()).expect("request"),
    };
    app.clone().oneshot(request).await.expect("response")
}

async fn promote(state: &AppState, user: &User) {
    sqlx::query("UPDATE users SET is_admin = 1 WHERE id = ?")
        .bind(user.id)
        .execute(&state.db)
        .await
        .expect("promote");
}

#[tokio::test]
async fn admin_routes_require_an_administrator() {
    let (_dir, state, app) = harness().await;
    let bob = create_user(&state, "bob").await;

    let anonymous = call(&app, Method::GET, "/api/admin/overview", None, None).await;
    assert_eq!(anonymous.status(), StatusCode::FORBIDDEN);

    let regular = call(
        &app,
        Method::GET,
        "/api/admin/overview",
        Some(actor(&bob)),
        None,
    )
    .await;
    assert_eq!(regular.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn lists_and_updates_users() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let bob = create_user(&state, "bob").await;
    let ctx = admin_actor(&admin);

    let listed = call(
        &app,
        Method::GET,
        "/api/admin/users?q=bob",
        Some(ctx.clone()),
        None,
    )
    .await;
    assert_eq!(listed.status(), StatusCode::OK);
    let body = body_json(listed).await;
    assert_eq!(body["total"], json!(1));
    assert_eq!(body["items"][0]["username"], json!("bob"));

    let updated = call(
        &app,
        Method::PATCH,
        &format!("/api/admin/users/{}", bob.id),
        Some(ctx.clone()),
        Some(json!({
            "email": "bob-new@test.local",
            "email_verified": true,
            "first_name": "Bob",
        })),
    )
    .await;
    assert_eq!(updated.status(), StatusCode::OK);
    let row: (String, String, bool) =
        sqlx::query_as("SELECT email, first_name, email_verified FROM users WHERE id = ?")
            .bind(bob.id)
            .fetch_one(&state.db)
            .await
            .expect("row");
    assert_eq!(row.0, "bob-new@test.local");
    assert_eq!(row.1, "Bob");
    assert!(row.2);

    let conflict = call(
        &app,
        Method::PATCH,
        &format!("/api/admin/users/{}", bob.id),
        Some(ctx.clone()),
        Some(json!({ "email": admin.email })),
    )
    .await;
    assert_eq!(conflict.status(), StatusCode::CONFLICT);

    let audit = call(&app, Method::GET, "/api/admin/audit", Some(ctx), None).await;
    assert_eq!(audit.status(), StatusCode::OK);
    let body = body_json(audit).await;
    assert!(body["total"].as_i64().unwrap_or(0) >= 1);
}

#[tokio::test]
async fn creates_users_even_when_registration_is_disabled() {
    let (_dir, state) = test_state_with(|config| config.registration_enabled = false).await;
    let app = crate::routes::build(state.clone());
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;

    let created = call(
        &app,
        Method::POST,
        "/api/admin/users",
        Some(admin_actor(&admin)),
        Some(json!({
            "username": "carol",
            "email": "carol@test.local",
            "email_verified": true,
            "is_admin": false,
        })),
    )
    .await;
    assert_eq!(created.status(), StatusCode::CREATED);
    let body = body_json(created).await;
    assert_eq!(body["user"]["username"], json!("carol"));
    assert_eq!(body["user"]["has_password"], json!(false));

    let namespace: Option<i64> =
        sqlx::query_scalar("SELECT id FROM namespaces WHERE name = 'carol' LIMIT 1")
            .fetch_optional(&state.db)
            .await
            .expect("namespace");
    assert!(namespace.is_some());
}

#[tokio::test]
async fn protects_self_and_the_last_administrator() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let ctx = admin_actor(&admin);

    let demote_self = call(
        &app,
        Method::PATCH,
        &format!("/api/admin/users/{}", admin.id),
        Some(ctx.clone()),
        Some(json!({ "is_admin": false })),
    )
    .await;
    assert_eq!(demote_self.status(), StatusCode::BAD_REQUEST);

    let delete_self = call(
        &app,
        Method::DELETE,
        &format!("/api/admin/users/{}", admin.id),
        Some(ctx.clone()),
        Some(json!({ "confirm": "admin" })),
    )
    .await;
    assert_eq!(delete_self.status(), StatusCode::BAD_REQUEST);

    let other = create_user(&state, "other").await;
    promote(&state, &other).await;
    let demote_other = call(
        &app,
        Method::PATCH,
        &format!("/api/admin/users/{}", other.id),
        Some(ctx),
        Some(json!({ "is_admin": false })),
    )
    .await;
    assert_eq!(demote_other.status(), StatusCode::OK);
}

#[tokio::test]
async fn password_reset_link_requires_a_password_and_temporary_always_works() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let bob = create_user(&state, "bob").await;
    let ctx = admin_actor(&admin);

    // Turn Bob into an SSO-only account.
    sqlx::query("UPDATE users SET password_hash = '!oidc-deadbeef' WHERE id = ?")
        .bind(bob.id)
        .execute(&state.db)
        .await
        .expect("sentinel");

    let link = call(
        &app,
        Method::POST,
        &format!("/api/admin/users/{}/password-reset", bob.id),
        Some(ctx.clone()),
        Some(json!({ "mode": "link" })),
    )
    .await;
    assert_eq!(link.status(), StatusCode::BAD_REQUEST);

    let temporary = call(
        &app,
        Method::POST,
        &format!("/api/admin/users/{}/password-reset", bob.id),
        Some(ctx.clone()),
        Some(json!({ "mode": "temporary", "must_change": true })),
    )
    .await;
    assert_eq!(temporary.status(), StatusCode::OK);
    let body = body_json(temporary).await;
    assert!(body["password"].as_str().unwrap_or_default().len() >= 16);
    let must_change: bool =
        sqlx::query_scalar("SELECT must_change_password FROM users WHERE id = ?")
            .bind(bob.id)
            .fetch_one(&state.db)
            .await
            .expect("must change");
    assert!(must_change);

    // Removing the only sign-in method is refused for an SSO-less account.
    let clear = call(
        &app,
        Method::POST,
        &format!("/api/admin/users/{}/password", bob.id),
        Some(ctx),
        Some(json!({ "password": null })),
    )
    .await;
    assert_eq!(clear.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn suspension_blocks_password_login_and_enable_restores_it() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let bob = create_user(&state, "bob").await;
    let ctx = admin_actor(&admin);

    let disabled = call(
        &app,
        Method::POST,
        &format!("/api/admin/users/{}/disable", bob.id),
        Some(ctx.clone()),
        Some(json!({ "confirm": "bob", "reason": "testing" })),
    )
    .await;
    assert_eq!(disabled.status(), StatusCode::NO_CONTENT);

    let login = call(
        &app,
        Method::POST,
        "/api/auth/login",
        None,
        Some(json!({
            "identifier": "bob",
            "password": "correct-horse-battery",
        })),
    )
    .await;
    assert_eq!(login.status(), StatusCode::FORBIDDEN);
    let body = body_json(login).await;
    assert_eq!(body["error"]["code"], json!("account_disabled"));

    let enabled = call(
        &app,
        Method::POST,
        &format!("/api/admin/users/{}/enable", bob.id),
        Some(ctx),
        None,
    )
    .await;
    assert_eq!(enabled.status(), StatusCode::NO_CONTENT);

    let login = call(
        &app,
        Method::POST,
        "/api/auth/login",
        None,
        Some(json!({
            "identifier": "bob",
            "password": "correct-horse-battery",
        })),
    )
    .await;
    assert_eq!(login.status(), StatusCode::OK);
}

#[tokio::test]
async fn deletion_requires_the_typed_name_and_cascades() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let bob = create_user(&state, "bob").await;
    let ctx = admin_actor(&admin);

    let wrong = call(
        &app,
        Method::DELETE,
        &format!("/api/admin/users/{}", bob.id),
        Some(ctx.clone()),
        Some(json!({ "confirm": "wrong" })),
    )
    .await;
    assert_eq!(wrong.status(), StatusCode::BAD_REQUEST);

    let deleted = call(
        &app,
        Method::DELETE,
        &format!("/api/admin/users/{}", bob.id),
        Some(ctx),
        Some(json!({ "confirm": "bob" })),
    )
    .await;
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);

    let remaining: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE id = ?")
        .bind(bob.id)
        .fetch_optional(&state.db)
        .await
        .expect("user");
    assert!(remaining.is_none());
    let namespace: Option<i64> =
        sqlx::query_scalar("SELECT id FROM namespaces WHERE name = 'bob' LIMIT 1")
            .fetch_optional(&state.db)
            .await
            .expect("namespace");
    assert!(namespace.is_none());
}

#[tokio::test]
async fn maintenance_tasks_run_and_record_results() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let ctx = admin_actor(&admin);

    let started = call(
        &app,
        Method::POST,
        "/api/admin/tasks",
        Some(ctx.clone()),
        Some(json!({ "kind": "db_quick_check", "params": {} })),
    )
    .await;
    assert_eq!(started.status(), StatusCode::ACCEPTED);
    let body = body_json(started).await;
    let id = body["id"].as_str().expect("task id").to_string();

    let mut task = None;
    for _ in 0..100 {
        if let Some(found) = crate::tasks::TaskManager::find(&state.db, &id)
            .await
            .expect("find")
            && found.status != "running"
            && found.status != "queued"
        {
            task = Some(found);
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let task = task.expect("finished task");
    assert_eq!(task.status, "succeeded");
    assert_eq!(
        task.result
            .as_ref()
            .and_then(|result| result.get("ok"))
            .and_then(Value::as_bool),
        Some(true)
    );

    let unknown = call(
        &app,
        Method::POST,
        "/api/admin/tasks",
        Some(ctx),
        Some(json!({ "kind": "nope" })),
    )
    .await;
    assert_eq!(unknown.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn overview_and_system_report_instance_state() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    create_user(&state, "bob").await;

    let overview = call(
        &app,
        Method::GET,
        "/api/admin/overview",
        Some(admin_actor(&admin)),
        None,
    )
    .await;
    assert_eq!(overview.status(), StatusCode::OK);
    let body = body_json(overview).await;
    assert_eq!(body["counts"]["users"], json!(2));
    assert_eq!(body["counts"]["admin_users"], json!(1));
    assert!(body["series"]["signups"].is_array());
    assert!(body["series"]["pulls"].is_array());
    assert!(body["series"]["pushes"].is_array());
    assert!(body["storage"]["top_repositories"].is_array());

    let system = call(
        &app,
        Method::GET,
        "/api/admin/system",
        Some(admin_actor(&admin)),
        None,
    )
    .await;
    assert_eq!(system.status(), StatusCode::OK);
    let body = body_json(system).await;
    assert_eq!(body["security"]["jwt_secret_configured"], json!(true));
}

#[tokio::test]
async fn namespace_and_repository_administration() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let bob = create_user(&state, "bob").await;
    let carol = create_user(&state, "carol").await;
    let ctx = admin_actor(&admin);
    let now = chrono::Utc::now();

    sqlx::query(
        "INSERT INTO namespaces (name, kind, owner_user_id, description, is_public, created_at, updated_at) \
         VALUES ('team', 'workspace', ?, 'old', 0, ?, ?)",
    )
    .bind(bob.id)
    .bind(now)
    .bind(now)
    .execute(&state.db)
    .await
    .expect("namespace");
    let namespace_id: i64 = sqlx::query_scalar("SELECT id FROM namespaces WHERE name = 'team'")
        .fetch_one(&state.db)
        .await
        .expect("namespace id");
    sqlx::query(
        "INSERT INTO repositories \
         (namespace_id, name, path, description, is_public, is_hidden, created_by, created_at, updated_at) \
         VALUES (?, 'team/api', 'api', 'old repo', 0, 0, ?, ?, ?)",
    )
    .bind(namespace_id)
    .bind(bob.id)
    .bind(now)
    .bind(now)
    .execute(&state.db)
    .await
    .expect("repository");
    let repository_id: i64 =
        sqlx::query_scalar("SELECT id FROM repositories WHERE name = 'team/api'")
            .fetch_one(&state.db)
            .await
            .expect("repository id");

    let listed = call(
        &app,
        Method::GET,
        "/api/admin/namespaces?q=team",
        Some(ctx.clone()),
        None,
    )
    .await;
    assert_eq!(listed.status(), StatusCode::OK);
    let body = body_json(listed).await;
    assert_eq!(body["items"][0]["name"], json!("team"));
    assert_eq!(body["items"][0]["owner"]["username"], json!("bob"));

    let detail = call(
        &app,
        Method::GET,
        &format!("/api/admin/namespaces/{namespace_id}"),
        Some(ctx.clone()),
        None,
    )
    .await;
    assert_eq!(detail.status(), StatusCode::OK);
    let body = body_json(detail).await;
    assert_eq!(body["repositories"][0]["name"], json!("team/api"));

    let updated = call(
        &app,
        Method::PATCH,
        &format!("/api/admin/namespaces/{namespace_id}"),
        Some(ctx.clone()),
        Some(json!({ "description": "new", "is_public": true })),
    )
    .await;
    assert_eq!(updated.status(), StatusCode::OK);
    assert_eq!(body_json(updated).await["description"], json!("new"));

    let added = call(
        &app,
        Method::POST,
        &format!("/api/admin/namespaces/{namespace_id}/members"),
        Some(ctx.clone()),
        Some(json!({ "username": "carol", "role": "admin" })),
    )
    .await;
    assert_eq!(added.status(), StatusCode::NO_CONTENT);
    let role: Option<String> = sqlx::query_scalar(
        "SELECT role FROM namespace_members WHERE namespace_id = ? AND user_id = ?",
    )
    .bind(namespace_id)
    .bind(carol.id)
    .fetch_optional(&state.db)
    .await
    .expect("member");
    assert_eq!(role.as_deref(), Some("admin"));

    let repositories = call(
        &app,
        Method::GET,
        "/api/admin/repositories?namespace=team",
        Some(ctx.clone()),
        None,
    )
    .await;
    assert_eq!(repositories.status(), StatusCode::OK);
    let body = body_json(repositories).await;
    assert_eq!(body["items"][0]["name"], json!("team/api"));

    let patched = call(
        &app,
        Method::PATCH,
        &format!("/api/admin/repositories/{repository_id}"),
        Some(ctx.clone()),
        Some(json!({ "is_hidden": true, "description": "hidden now" })),
    )
    .await;
    assert_eq!(patched.status(), StatusCode::OK);
    let body = body_json(patched).await;
    assert_eq!(body["is_hidden"], json!(true));
    assert_eq!(body["description"], json!("hidden now"));

    let deleted = call(
        &app,
        Method::DELETE,
        &format!("/api/admin/repositories/{repository_id}"),
        Some(ctx.clone()),
        Some(json!({ "confirm": "team/api" })),
    )
    .await;
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);

    let deleted = call(
        &app,
        Method::DELETE,
        &format!("/api/admin/namespaces/{namespace_id}"),
        Some(ctx),
        Some(json!({ "confirm": "team" })),
    )
    .await;
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn credential_inventory_lists_and_revokes() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let bob = create_user(&state, "bob").await;
    let ctx = admin_actor(&admin);
    let now = chrono::Utc::now();

    sqlx::query(
        "INSERT INTO app_passwords \
         (user_id, name, token_prefix, token_suffix, token_hash, created_at) \
         VALUES (?, 'laptop', 'lh_abc', 'xyz', 'hash', ?)",
    )
    .bind(bob.id)
    .bind(now)
    .execute(&state.db)
    .await
    .expect("app password");
    let app_password_id: i64 = sqlx::query_scalar("SELECT id FROM app_passwords WHERE user_id = ?")
        .bind(bob.id)
        .fetch_one(&state.db)
        .await
        .expect("app password id");

    sqlx::query(
        "INSERT INTO service_accounts \
         (owner_user_id, name, username, description, token_prefix, token_suffix, token_hash, created_at) \
         VALUES (?, 'ci', 'sa-bob-ci', NULL, 'lh_abc', 'xyz', 'hash', ?)",
    )
    .bind(bob.id)
    .bind(now)
    .execute(&state.db)
    .await
    .expect("service account");
    let account_id: i64 =
        sqlx::query_scalar("SELECT id FROM service_accounts WHERE owner_user_id = ?")
            .bind(bob.id)
            .fetch_one(&state.db)
            .await
            .expect("service account id");

    let app_passwords = call(
        &app,
        Method::GET,
        "/api/admin/app-passwords?q=bob",
        Some(ctx.clone()),
        None,
    )
    .await;
    assert_eq!(app_passwords.status(), StatusCode::OK);
    let body = body_json(app_passwords).await;
    assert_eq!(body["items"][0]["username"], json!("bob"));

    let accounts = call(
        &app,
        Method::GET,
        "/api/admin/service-accounts?q=ci",
        Some(ctx.clone()),
        None,
    )
    .await;
    assert_eq!(accounts.status(), StatusCode::OK);
    assert_eq!(body_json(accounts).await["items"][0]["name"], json!("ci"));

    let revoked = call(
        &app,
        Method::DELETE,
        &format!("/api/admin/app-passwords/{app_password_id}"),
        Some(ctx.clone()),
        None,
    )
    .await;
    assert_eq!(revoked.status(), StatusCode::NO_CONTENT);

    let deleted = call(
        &app,
        Method::DELETE,
        &format!("/api/admin/service-accounts/{account_id}"),
        Some(ctx),
        None,
    )
    .await;
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn csv_exports_are_administrator_only_and_route_correctly() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    create_user(&state, "bob").await;

    let response = call(
        &app,
        Method::GET,
        "/api/admin/users/export?q=bob",
        Some(admin_actor(&admin)),
        None,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("text/csv; charset=utf-8")
    );
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("csv body");
    let text = String::from_utf8(body.to_vec()).expect("utf8");
    assert!(text.contains("username"));
    assert!(text.contains("\"bob\""));

    let anonymous = call(&app, Method::GET, "/api/admin/users/export", None, None).await;
    assert_eq!(anonymous.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn suspension_invalidates_an_existing_web_session() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let bob = create_user(&state, "bob").await;

    let login = call(
        &app,
        Method::POST,
        "/api/auth/login",
        None,
        Some(json!({
            "identifier": "bob",
            "password": "correct-horse-battery",
        })),
    )
    .await;
    assert_eq!(login.status(), StatusCode::OK);
    let cookie =
        crate::auth::test_support::cookie_pair(&login, "lighthouse_token").expect("access cookie");

    // Set the suspension flag directly so this exercises the resolver's
    // disabled check rather than the session revocation that the admin
    // endpoint performs.
    sqlx::query("UPDATE users SET disabled_at = ? WHERE id = ?")
        .bind(chrono::Utc::now())
        .bind(bob.id)
        .execute(&state.db)
        .await
        .expect("disable");

    let request = Request::builder()
        .method(Method::GET)
        .uri("/api/auth/me")
        .header("cookie", cookie)
        .body(Body::empty())
        .expect("request");
    let response = app.clone().oneshot(request).await.expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn temporary_password_must_be_changed_and_keeps_the_current_session() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    let bob = create_user(&state, "bob").await;

    let temporary = call(
        &app,
        Method::POST,
        &format!("/api/admin/users/{}/password-reset", bob.id),
        Some(admin_actor(&admin)),
        Some(json!({ "mode": "temporary", "must_change": true })),
    )
    .await;
    assert_eq!(temporary.status(), StatusCode::OK);
    let password = body_json(temporary).await["password"]
        .as_str()
        .expect("temporary password")
        .to_string();

    let login = call(
        &app,
        Method::POST,
        "/api/auth/login",
        None,
        Some(json!({ "identifier": "bob", "password": password })),
    )
    .await;
    assert_eq!(login.status(), StatusCode::OK);
    let cookie =
        crate::auth::test_support::cookie_pair(&login, "lighthouse_token").expect("access cookie");

    let me_request = || {
        Request::builder()
            .method(Method::GET)
            .uri("/api/auth/me")
            .header("cookie", cookie.clone())
            .body(Body::empty())
            .expect("request")
    };
    let response = app.clone().oneshot(me_request()).await.expect("me");
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        body_json(response).await["user"]["must_change_password"],
        json!(true)
    );

    let change = Request::builder()
        .method(Method::POST)
        .uri("/api/auth/change-password")
        .header("cookie", cookie.clone())
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "current_password": password,
                "new_password": "a-brand-new-password",
            })
            .to_string(),
        ))
        .expect("request");
    let response = app.clone().oneshot(change).await.expect("change");
    assert_eq!(response.status(), StatusCode::OK);

    let response = app.clone().oneshot(me_request()).await.expect("me again");
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        body_json(response).await["user"]["must_change_password"],
        json!(false)
    );
}

#[tokio::test]
async fn list_endpoints_accept_pagination_and_filters() {
    let (_dir, state, app) = harness().await;
    let admin = create_user(&state, "admin").await;
    promote(&state, &admin).await;
    create_user(&state, "bob").await;
    let ctx = admin_actor(&admin);

    let urls = [
        "/api/admin/users?page=1&per_page=25",
        "/api/admin/users?filter=admin&sort=username&page=2&per_page=10",
        "/api/admin/namespaces?page=1&per_page=25&kind=user",
        "/api/admin/repositories?page=1&per_page=25&sort=name",
        "/api/admin/repositories?visibility=public&hidden=false&page=1&per_page=25",
        "/api/admin/app-passwords?page=1&per_page=25",
        "/api/admin/service-accounts?page=1&per_page=25",
        "/api/admin/audit?page=1&per_page=25",
        "/api/admin/audit?success=false&page=1&per_page=25",
        "/api/admin/login-events?page=1&per_page=25",
        "/api/admin/login-events?success=false&page=1&per_page=25",
        "/api/admin/registry-events?page=1&per_page=25",
    ];
    for uri in urls {
        let response = call(&app, Method::GET, uri, Some(ctx.clone()), None).await;
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        let body = body_json(response).await;
        assert!(body["items"].is_array(), "{uri}");
        assert!(body["total"].is_number(), "{uri}");
        assert!(body["page"].is_number(), "{uri}");
        assert!(body["per_page"].is_number(), "{uri}");
    }
}
