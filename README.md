# VoltEdge order automation

An online electronics shop that checks and saves every order in a database, ready for automated processing.

**[Open the demo shop](https://a3ajagbe.github.io/voltedge-order-automation/)**

VoltEdge Electronics is a fictional business. Prices and stock are simulated, no payment is taken and nothing is delivered.

![The VoltEdge storefront](images/storefront.png)

## Status

- Done: storefront, database and order rules
- In progress: n8n workflow for customer emails, Slack alerts, payment confirmation and a daily summary

## How an order works

1. The customer fills a basket and enters their details.
2. The database checks the order, works out the total from its own prices and saves it with a unique reference.
3. The customer sees the reference, with payment shown as pending.

The order is saved before any automation runs, so an email or Slack problem cannot lose it.

## Order rules

| Situation | What happens |
| --- | --- |
| Total of ₦500,000 or more | Earns 5% store credit, which stays pending until payment is confirmed |
| More than 5 of one product, or more than is in stock | Sent for review |
| Same basket ordered again within 10 minutes | Sent for review as a possible duplicate |
| Known email with a different phone number | Sent for review |
| Payment confirmed | Store credit becomes active and stock is reduced |

## Security

The storefront can only read active products and place an order. It cannot read orders or customers, set its own prices, or confirm a payment. The key in `storefront/config.js` is a Supabase publishable key, which is designed to be public.

## Built with

HTML, CSS and JavaScript, Supabase (Postgres) and GitHub Pages.

## Files

- `storefront/`: the website and product illustrations
- `database/`: the SQL for tables, rules and products, numbered in the order to run them

## Set up your own copy

1. Create a Supabase project and run the files in `database/` in order.
2. Put your project URL and publishable key in `storefront/config.js`, and your project URL in the `connect-src` line of `storefront/index.html`.
3. In the repository settings, set the GitHub Pages source to GitHub Actions.
