-- Einkaufslisten Ende-zu-Ende verschlüsselt: Listenname sowie Name, Menge, Barcode und Bild der
-- Artikel kommen verschlüsselt an ("e1:<Bereich>:…"). Barcode und Bildadresse können deshalb nicht
-- mehr in der Datenbank geprüft werden; verschlüsselte Werte sind zusätzlich erlaubt.
-- Die App prüft die Bildadresse nach dem Entschlüsseln (nur images.openfoodfacts.org).
-- Im Supabase-Dashboard unter "SQL Editor" einmal ausführen, bevor die neue App-Version live geht.

alter table public.shopping_items
    drop constraint if exists shopping_items_product_code_check,
    drop constraint if exists shopping_items_image_url_check;

alter table public.shopping_items
    add constraint shopping_items_product_code_check
        check (product_code ~ '^[0-9A-Za-z-]{1,64}$' or product_code ~ '^e1:[0-9a-f-]{36}:[A-Za-z0-9+/=]+$'),
    add constraint shopping_items_image_url_check
        check (image_url like 'https://images.openfoodfacts.org/%' or image_url ~ '^e1:[0-9a-f-]{36}:[A-Za-z0-9+/=]+$');
