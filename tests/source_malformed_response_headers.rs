use reader_rust::crawler::http_client::HttpClient;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

async fn malformed_response_server() -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = [0u8; 4096];
        let _ = stream.read(&mut request).await;
        stream
            .write_all(
                b"HTTP/1.1 200 OK\r\nBad Header: value\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK",
            )
            .await
            .unwrap();
    });
    (format!("http://{addr}/"), server)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn source_client_ignores_invalid_response_headers() {
    let (strict_url, strict_server) = malformed_response_server().await;
    let strict = reqwest::Client::builder()
        .http1_only()
        .no_proxy()
        .build()
        .unwrap();
    assert!(strict.get(&strict_url).send().await.is_err());
    strict_server.await.unwrap();

    let (source_url, source_server) = malformed_response_server().await;
    let client = HttpClient::new(10, None)
        .unwrap()
        .source_context("test", "https://source.example.test", None)
        .unwrap()
        .client;
    let response = client.get(&source_url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.text().await.unwrap(), "OK");
    source_server.await.unwrap();
}
