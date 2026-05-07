FROM debian:bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    kamailio \
    kamailio-tls-modules \
    openssl \
  && openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout /etc/kamailio/cert.pem \
    -out /etc/kamailio/cert.pem \
    -days 3650 \
    -subj /CN=sip.metacells.dev \
  && rm -rf /var/lib/apt/lists/*

EXPOSE 5060/tcp 5060/udp
