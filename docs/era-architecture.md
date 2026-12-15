# ERA Full System Architecture

ERA is a unified payment engine that normalizes payments across multiple
channels and providers. It separates provider-specific integrations from the
core transaction lifecycle so that routing, fraud checks, settlement, and
webhooks remain consistent across countries and payment methods.

## System Diagram

```mermaid
flowchart LR
    subgraph CLIENTS["Clients"]
        WEB["Web applications"]
        MOBILE["Mobile applications"]
        DASH["Merchant dashboard"]
        POS["ERA POS devices"]
        SDK["ERA SDKs"]
    end

    subgraph EDGE["Edge and access"]
        DNS["DNS and global traffic manager"]
        CDN["CDN"]
        WAF["WAF and DDoS protection"]
        LB["Load balancer"]
        APIGW["API gateway<br/>Authentication, rate limits,<br/>idempotency, request validation"]
    end

    subgraph ENGINE["ERA payment engine"]
        ORCH["Payment orchestrator"]
        INIT["Payment initialization"]
        VERIFY["Payment verification"]
        STATE["Transaction state machine"]
        REFUND["Refunds"]
        CHARGEBACK["Chargebacks"]
        TRANSFER["Transfers"]
        WEBHOOK["Webhook processor"]
        RETRY["Retry and reconciliation worker"]
    end

    subgraph ROUTING["Smart routing engine"]
        ROUTER["Routing decision engine"]
        RULES["Country and method rules"]
        HEALTH["Provider health monitor"]
        SUCCESS["Success-rate analytics"]
        PREF["Merchant and customer preferences"]
        FEES["Fee and network-cost analysis"]
    end

    subgraph CHANNELS["Payment channels"]
        CARD["Cards<br/>Visa, Mastercard, Verve<br/>3DS and tokenization"]
        BANK["Bank transfers<br/>Virtual accounts and verification"]
        MM["Mobile money<br/>MTN, Airtel, Vodafone, M-Pesa"]
        USSD["USSD payments"]
        QR["QR payments"]
        TAP["Tap-to-pay"]
    end

    subgraph PROVIDERS["External providers"]
        PSP["Card acquirers and PSPs"]
        BANKAPI["Banks and NUBAN providers"]
        MMO["Mobile money operators"]
        USSDP["USSD providers"]
        POSP["POS and terminal networks"]
    end

    subgraph SECURITY["Fraud and security"]
        FRAUD["Fraud scoring"]
        DEVICE["Device fingerprinting"]
        IP["IP risk scoring"]
        VELOCITY["Velocity checks"]
        LIST["Blacklist and whitelist"]
        BEHAVIOR["Behavioral analysis"]
        KMS["KMS and secrets manager"]
        IAM["IAM and RBAC"]
    end

    subgraph SETTLEMENT["Settlement and financial operations"]
        SCHED["Settlement scheduler"]
        T1["T+1 settlement"]
        INSTANT["Instant settlement"]
        SPLIT["Split payments"]
        PAYOUT["Payout scheduling"]
        FX["Multi-currency and FX"]
        LEDGER["Double-entry ledger"]
        RECON["Reconciliation"]
    end

    subgraph DATA["Data and storage"]
        TXDB["Transaction database"]
        MERCHANTDB["Merchant database"]
        FRAUDDB["Fraud database"]
        LEDGERDB["Ledger database"]
        LOGDB["Audit and logs database"]
        CACHE["Redis cache"]
        STREAM["Event stream and queue"]
        WAREHOUSE["Analytics warehouse"]
    end

    subgraph OPS["Operations and observability"]
        METRICS["Metrics and dashboards"]
        ALERTS["Alerts and incident management"]
        TRACE["Distributed tracing"]
        LOGS["Centralized logging"]
        AUDIT["Audit trails"]
        CICD["CI/CD and canary deployments"]
    end

    subgraph DEV["Developer experience"]
        SANDBOX["Sandbox environment"]
        DOCS["API documentation"]
        SDKS["Node, Python, PHP, Java, and Go SDKs"]
        DELIVERY["Webhook delivery service"]
    end

    WEB --> DNS
    MOBILE --> DNS
    DASH --> DNS
    POS --> DNS
    SDK --> DNS
    DNS --> CDN --> WAF --> LB --> APIGW
    APIGW --> ORCH
    APIGW --> SANDBOX
    APIGW --> DOCS
    APIGW --> SDKS

    ORCH --> INIT
    ORCH --> VERIFY
    ORCH --> STATE
    ORCH --> REFUND
    ORCH --> CHARGEBACK
    ORCH --> TRANSFER
    ORCH --> WEBHOOK
    ORCH --> RETRY

    INIT --> ROUTER
    VERIFY --> ROUTER
    ROUTER --> RULES
    ROUTER --> HEALTH
    ROUTER --> SUCCESS
    ROUTER --> PREF
    ROUTER --> FEES

    ROUTER --> CARD
    ROUTER --> BANK
    ROUTER --> MM
    ROUTER --> USSD
    ROUTER --> QR
    ROUTER --> TAP

    CARD --> PSP
    BANK --> BANKAPI
    MM --> MMO
    USSD --> USSDP
    QR --> PSP
    TAP --> POSP

    ORCH --> FRAUD
    FRAUD --> DEVICE
    FRAUD --> IP
    FRAUD --> VELOCITY
    FRAUD --> LIST
    FRAUD --> BEHAVIOR

    ORCH --> SCHED
    SCHED --> T1
    SCHED --> INSTANT
    SCHED --> SPLIT
    SCHED --> PAYOUT
    SCHED --> FX
    SCHED --> LEDGER
    SCHED --> RECON

    ORCH --> TXDB
    ORCH --> MERCHANTDB
    FRAUD --> FRAUDDB
    LEDGER --> LEDGERDB
    ORCH --> STREAM
    STREAM --> WEBHOOK
    STREAM --> RETRY
    STREAM --> RECON
    STREAM --> WAREHOUSE

    TXDB --> CACHE
    TXDB --> LOGDB
    APIGW --> IAM
    TXDB --> KMS
    MERCHANTDB --> KMS
    FRAUDDB --> KMS
    LEDGERDB --> KMS
    LOGDB --> KMS

    ORCH --> METRICS
    ORCH --> ALERTS
    ORCH --> TRACE
    ORCH --> LOGS
    ORCH --> AUDIT
    ORCH --> CICD

    DELIVERY --> WEB
    DELIVERY --> MOBILE
    DELIVERY --> DASH
    DELIVERY --> POS
    DELIVERY --> SDK
    PSP --> ORCH
    BANKAPI --> ORCH
    MMO --> ORCH
    USSDP --> ORCH
    POSP --> ORCH
```

## Payment Flow

1. A client submits a payment through the API, SDK, dashboard, or POS.
2. The API gateway authenticates the request, validates it, and enforces
   idempotency and rate limits.
3. The payment orchestrator creates a transaction and invokes the fraud layer.
4. The routing engine chooses a channel using country, payment method, fees,
   provider health, historical success, and merchant preferences.
5. The channel adapter translates ERA's normalized request into the selected
   provider's API.
6. The provider response is normalized into ERA's transaction state machine.
7. The transaction is persisted and published to the event stream.
8. Webhook delivery, retries, reconciliation, analytics, and settlement consume
   events independently.
9. The settlement engine applies fees, splits, FX, and payout rules to the
   double-entry ledger.
10. Monitoring, tracing, and audit systems observe the entire lifecycle.

## Core Boundaries

### Payment engine

The payment engine owns transaction lifecycle, idempotency, provider
normalization, retries, refunds, chargebacks, transfers, and webhook
orchestration. Provider-specific behavior belongs behind channel adapters.

### Routing engine

The routing engine evaluates a request without owning the payment lifecycle.
It returns a ranked provider or channel decision that the payment engine
executes. Routing decisions should be explainable and observable.

### Fraud and security

Fraud scoring is a decision service that can approve, challenge, or reject a
payment. Sensitive card data should remain in a PCI-compliant vault or
certified provider boundary rather than being stored by ERA unnecessarily.

### Settlement and ledger

Settlement is driven from immutable financial events. ERA should maintain a
double-entry ledger, calculate fees and splits, and reconcile provider
balances before releasing payouts.

### Event-driven operations

The event stream decouples payment execution from webhooks, retries,
reconciliation, analytics, and settlement. Consumers must be durable,
idempotent, and able to replay events.

## Reliability and Scaling

- Deploy critical services across multiple availability zones.
- Scale the API gateway, payment orchestrator, fraud service, routing service,
  settlement workers, and webhook delivery independently.
- Use queue backpressure and retry policies with bounded exponential backoff.
- Persist a durable transaction state before contacting external providers.
- Use idempotency keys for payment initiation, transfers, refunds, and
  webhook processing.
- Reconcile provider records against ERA records on a schedule and after
  failures.
- Use canary deployments, circuit breakers, provider health checks, and
  automatic failover.

## Security and Compliance

- Use short-lived credentials, workload identities, and least-privilege RBAC.
- Encrypt data in transit and at rest; manage keys through a dedicated KMS.
- Keep PCI-sensitive card data outside the core transaction database.
- Apply NDPR, AML/KYC, SCUML, and applicable country-specific controls.
- Maintain tamper-evident audit logs and traceable administrative actions.
- Separate sandbox and production credentials, data, and infrastructure.

## Recommended API Surface

| Endpoint | Purpose |
| --- | --- |
| `POST /payments/initiate` | Start a payment and receive a provider or channel redirect |
| `POST /payments/verify` | Verify a payment against provider and ERA state |
| `POST /transfers/create` | Create a transfer |
| `POST /transfers/verify` | Verify a transfer |
| `POST /refunds/create` | Create a refund |
| `POST /chargebacks/create` | Record or initiate a chargeback |
| `GET /payments/{id}` | Retrieve normalized transaction state |

All mutating endpoints should accept an idempotency key and return a stable,
normalized ERA transaction identifier.
