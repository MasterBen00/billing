# Ledgerline for Spring Boot

A client for the Ledgerline API and checked webhooks, set up from two settings. It needs Java 17 or newer and Spring Boot 4.2.

- `ledgerline-spring-boot-starter`: the library.
- `sample-app`: a small product that sells a subscription and closes access when it is no longer paid.

## Add it to your app

The starter is not on Maven Central, so install it on your computer first. In this folder:

```
./mvnw install -DskipTests
```

On Windows, use `.\mvnw.cmd`. Then add it to a Spring Boot web app:

```xml
<dependency>
  <groupId>com.baniamin</groupId>
  <artifactId>ledgerline-spring-boot-starter</artifactId>
  <version>0.1.0</version>
</dependency>
```

Create a key under Developers in Ledgerline and set it as an environment variable, so it never ends up in Git:

```
LEDGERLINE_API_KEY=sk_test_...
```

## Start a subscription

```java
package com.example.demo;

import com.baniamin.ledgerline.Ledgerline.NewSubscription;
import com.baniamin.ledgerline.Ledgerline.Subscription;
import com.baniamin.ledgerline.LedgerlineClient;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class SignupController {
    private final LedgerlineClient ledgerline;

    SignupController(LedgerlineClient ledgerline) { this.ledgerline = ledgerline; }

    @PostMapping("/signup")
    Subscription signUp(@RequestParam String name, @RequestParam String email, @RequestParam String priceId) {
        var customer = ledgerline.createCustomer(name, email, "USD");
        return ledgerline.createSubscription(new NewSubscription(customer.id(), priceId));
    }
}
```

The price ids are on the Plans page and in `ledgerline.prices()`. Money is a whole number of cents or poisha.

A request that gets no answer is tried twice more with the same `Idempotency-Key`, so nothing happens twice. If your app may restart in between, give the request a key of your own: `ledgerline.withIdempotencyKey("signup-" + userId).createCustomer(...)`. A refusal is a `LedgerlineException` with a `code()` to decide on.

## Receive webhooks

```java
package com.example.demo;

import com.baniamin.ledgerline.LedgerlineClient;
import com.baniamin.ledgerline.LedgerlineEvent;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

@Component
class BillingListener {
    private final LedgerlineClient ledgerline;

    BillingListener(LedgerlineClient ledgerline) { this.ledgerline = ledgerline; }

    @EventListener
    void on(LedgerlineEvent event) {
        if (!event.type().startsWith("subscription.")) return;
        var subscription = ledgerline.subscription(event.objectId());
        LoggerFactory.getLogger(getClass()).info("{} may use the product: {}", subscription.customerName(), subscription.grantsAccess());
    }
}
```

1. Ledgerline can only reach a public https address. While developing, a tunnel gives you one, such as `cloudflared tunnel --url http://localhost:8080`.
2. On the Webhooks page, add that address followed by `/webhooks/ledgerline`.
3. Set the signing secret it shows you and restart your app:

```
LEDGERLINE_WEBHOOK_SECRET=whsec_...
```

Only webhooks with a valid, recent signature reach your listener. If the listener throws, Ledgerline sends the event again later. An event can arrive twice or out of order, so read the current record as above, or remember each `event.id()`.

With Spring Security, allow POST to `/webhooks/ledgerline` without signing in and turn off CSRF protection for that address. The signature does that job.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `ledgerline.api-key` | | Required. |
| `ledgerline.webhook-secret` | | Webhooks are received once this is set. |
| `ledgerline.webhook-path` | `/webhooks/ledgerline` | |
| `ledgerline.base-url` | `https://ledgerline.itsbaniamin.workers.dev` | |
| `ledgerline.timeout` | `10s` | For one try. |

## Run the sample

Set `LEDGERLINE_API_KEY`, run this and open http://localhost:8080:

```
./mvnw package -DskipTests
java -jar sample-app/target/ledgerline-sample-app-0.1.0.jar
```

Sign up a company, switch its test card to one that fails in Ledgerline, and move the clock past the renewal and its retries. With webhooks set up, its access closes by itself.

The page has no sign-in and keeps its members in memory, so it is an example and not something to put online.
