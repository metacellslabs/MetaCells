# Google Places Channel Setup

The Google Places channel powers the `=PLACES(...)` workbook formula for nearby
organization discovery.

## Formula

```text
=PLACES("10 dentists within 5 km of Kamppi Helsinki")
```

The result spills:

```text
phone | address | name | website | rating
```

Supported MVP request shapes include:

```text
=PLACES("coffee shops near 1600 Amphitheatre Parkway")
=PLACES("find beauty salons around Tverskaya 1")
=PLACES("аптеки рядом с метро Арбатская")
```

If the request omits a count, MetaCells uses 10. If it omits a radius,
MetaCells uses 5 km. The MVP result cap is 20.

## Credentials

Create a Google Maps Platform API key with these APIs enabled:

- Places API (New)
- Geocoding API

Preferred setup is a `Google Places` channel with `Google Maps API key` stored in
channel settings. For operator-managed deployments, set:

```bash
METACELLS_GOOGLE_PLACES_API_KEY=...
```

The API key is read server-side only. It is not sent to the browser, cell values,
or spill payloads.

## Runtime

`PLACES` is an effectful channel formula. During spreadsheet evaluation it records
a pending `google-places` invocation; the server handler geocodes the location,
calls Google Places Text Search (New), normalizes results, sorts by review count
then rating, and writes the spill matrix back through the existing formula result
path.
