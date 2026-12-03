"use client";

import { useEffect, useRef, useState } from "react";

// Same Google Maps JS key + Places library the legacy PHP CRM uses for its
// "create quotation" pickup-address field. Overridable via env, falls back to
// the existing key so it works out of the box.
const MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || "AIzaSyCse5f97FoDXrT5kKoeB1XGCxeCs12-mOE";

let mapsPromise = null;

// Inject the Maps JS + Places script exactly once per page, returning a promise
// that resolves when `google.maps.places` is ready.
function loadGoogleMaps() {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (window.google?.maps?.places) return Promise.resolve(window.google);
  if (mapsPromise) return mapsPromise;

  mapsPromise = new Promise((resolve, reject) => {
    const existing = document.getElementById("google-maps-places");
    if (existing) {
      existing.addEventListener("load", () => resolve(window.google));
      existing.addEventListener("error", reject);
      return;
    }
    const s = document.createElement("script");
    s.id = "google-maps-places";
    s.src = `https://maps.googleapis.com/maps/api/js?key=${MAPS_KEY}&libraries=places`;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve(window.google);
    s.onerror = reject;
    document.head.appendChild(s);
  });
  return mapsPromise;
}

/**
 * Text input with Google Places autocomplete, restricted to India — mirrors the
 * legacy CRM's pickup-address field. `value`/`onChange` keep it controlled; the
 * picked place's formatted_address is pushed back through onChange.
 *
 * PICK-ONLY (owner rule): an address is only valid if it was chosen from Google's
 * suggestion list, because the pin (lat/lng) that prices transport comes from the
 * pick. Typing is allowed — that is how the list is searched — but
 *   • paste, drop and "insert from clipboard" are blocked, so an address cannot be
 *     dropped in from elsewhere;
 *   • a pick with no coordinates (Enter on raw text, a city-level hit) is not a pick;
 *   • when the field loses focus holding text that was not picked, it snaps back to
 *     the last valid value (the saved address, or the last pick) and says so.
 * Because every address field in this app uses this component, the rule holds on
 * all of them without each screen re-implementing it.
 */
export default function PlacesAutocompleteInput({ value, onChange, onPlace, onInvalidate, className, placeholder, country = "in" }) {
  const inputRef = useRef(null);
  const acRef = useRef(null);
  // The last value that is allowed to be saved: the stored address, or the last
  // real pick. Updated from props only while the field is NOT being edited, so a
  // record loading in later counts as valid but half-typed text never does.
  const validRef = useRef(value ?? "");
  const [notice, setNotice] = useState("");
  // Keep the latest callbacks so the (once-bound) listener always calls current ones.
  const cbRef = useRef({ onChange, onPlace, onInvalidate });
  cbRef.current = { onChange, onPlace, onInvalidate };

  useEffect(() => {
    if (typeof document !== "undefined" && document.activeElement !== inputRef.current) {
      validRef.current = value ?? "";
    }
  }, [value]);

  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps()
      .then((google) => {
        if (cancelled || !google || !inputRef.current || acRef.current) return;
        const ac = new google.maps.places.Autocomplete(inputRef.current, {
          componentRestrictions: { country },
          fields: ["formatted_address", "geometry", "name", "types"],
        });
        ac.addListener("place_changed", () => {
          const place = ac.getPlace();
          const addr = place?.formatted_address || place?.name;
          const loc = place?.geometry?.location;
          let lat = loc ? loc.lat() : null;
          let lng = loc ? loc.lng() : null;
          // A city/state-level hit is not a pickup point. Google returns one when the
          // typed text isn't an exact pick (an address containing "Agra Post" resolved
          // to Agra, 1,932 km from Bengaluru). Drop the pin so the form asks for a pick.
          const t = place?.types || [];
          const broad = ["locality", "administrative_area_level_1", "administrative_area_level_2", "administrative_area_level_3", "country", "postal_town"];
          const fine = ["street_address", "route", "premise", "subpremise", "establishment", "point_of_interest", "sublocality", "sublocality_level_1", "sublocality_level_2", "neighborhood", "street_number", "postal_code"];
          const vp = place?.geometry?.viewport;
          const wide = vp ? Math.abs(vp.getNorthEast().lat() - vp.getSouthWest().lat()) > 0.2 : false;
          if ((t.some((x) => broad.includes(x)) && !t.some((x) => fine.includes(x))) || wide) {
            lat = null;
            lng = null;
            cbRef.current.onInvalidate?.();
          }
          // No coordinates ⇒ not a real pick (Enter on typed text, or a city-level hit).
          // Refuse it: put back the last valid value instead of accepting raw text.
          if (lat == null || lng == null) {
            setNotice("Choose a specific address from the dropdown list — typed text is not accepted.");
            cbRef.current.onChange?.(validRef.current);
            return;
          }
          setNotice("");
          validRef.current = addr || "";
          if (addr) cbRef.current.onChange?.(addr);
          cbRef.current.onPlace?.({ address: addr || "", lat, lng });
        });
        acRef.current = ac;
      })
      .catch(() => {
        // Maps failed to load — input still works as a plain text field.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [country]);

  // Snap back to the last valid value if the user leaves the field holding typed
  // text that was never picked. Delayed so a click on a suggestion (which blurs the
  // input first) lands (and its place details arrive) before this runs.
  const onBlur = () => {
    setTimeout(() => {
      const el = inputRef.current;
      if (!el) return;
      const cur = el.value ?? "";
      if (cur === validRef.current || cur === "") {
        if (cur === "") validRef.current = "";
        return;
      }
      cbRef.current.onChange?.(validRef.current);
      el.value = validRef.current;
      setNotice("Address must be chosen from the dropdown list — typed or pasted text is not accepted.");
    }, 800);
  };
  const block = (e) => {
    e.preventDefault();
    setNotice("Pasting is disabled — type a few letters and choose the address from the dropdown list.");
  };

  return (
    <>
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => {
          onChange?.(e.target.value);
          // Hand-typed text no longer matches the place Google gave us coordinates
          // for. A picked suggestion never fires this (Google sets the value itself),
          // so this only runs for real edits: tell the parent to drop the stale pin.
          onInvalidate?.();
        }}
        onPaste={block}
        onDrop={block}
        onBeforeInput={(e) => {
          const it = e.nativeEvent?.inputType || "";
          if (it === "insertFromPaste" || it === "insertFromDrop" || it === "insertFromYank" || it === "insertFromPasteAsQuotation") block(e);
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && (e.key === "v" || e.key === "V")) block(e);
          if (e.shiftKey && e.key === "Insert") block(e);
        }}
        onBlur={onBlur}
        className={className}
        placeholder={placeholder}
        autoComplete="off"
      />
      {notice ? <p className="mt-1 text-xs font-semibold text-rose-600">{notice}</p> : null}
    </>
  );
}
