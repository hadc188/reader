use reader_rust::{
    crawler::{
        fetcher::{fetch_with_client, RequestSpec},
        http_client::HttpClient,
    },
    model::book_source::BookSource,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

async fn read_headers(stream: &mut tokio::net::TcpStream) -> String {
    let mut data = Vec::new();
    let mut chunk = [0u8; 1024];
    while !data.windows(4).any(|window| window == b"\r\n\r\n") {
        let count = stream.read(&mut chunk).await.unwrap();
        if count == 0 {
            break;
        }
        data.extend_from_slice(&chunk[..count]);
    }
    String::from_utf8_lossy(&data).to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redirect_retries_without_stale_host_header() {
    let target_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let target_addr = target_listener.local_addr().unwrap();
    let origin_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin_addr = origin_listener.local_addr().unwrap();
    let target = tokio::spawn(async move {
        for _ in 0..2 {
            let Ok((mut stream, _)) = target_listener.accept().await else {
                return;
            };
            let headers = read_headers(&mut stream).await;
            if headers.contains(&format!("Host: 127.0.0.1:{}", origin_addr.port())) {
                drop(stream);
                continue;
            }
            let _ = stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK",
                )
                .await;
        }
    });

    let origin = tokio::spawn(async move {
        for _ in 0..2 {
            let Ok((mut stream, _)) = origin_listener.accept().await else {
                return;
            };
            let _ = read_headers(&mut stream).await;
            let response = format!(
                "HTTP/1.1 301 Moved Permanently\r\nLocation: http://127.0.0.1:{}/final\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                target_addr.port()
            );
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });

    let source = BookSource {
        book_source_url: format!("http://{}", origin_addr),
        ..Default::default()
    };
    let client = HttpClient::new(5, None)
        .unwrap()
        .source_context("test", &source.book_source_url, None)
        .unwrap()
        .client;
    let response = fetch_with_client(
        &client,
        RequestSpec {
            url: format!("http://{}/start", origin_addr),
            retry: 0,
            ..Default::default()
        },
    )
    .await
    .unwrap();

    assert_eq!(response.status, 200);
    assert_eq!(response.body, "OK");
    assert!(response.url.ends_with("/final"));
    origin.await.unwrap();
    target.await.unwrap();
}
