import psycopg2
import json

conn = psycopg2.connect(host='127.0.0.1', port=5433, user='postgres', dbname='postgres')
conn.autocommit = False
cur = conn.cursor()

try:
    # Ensure reviews table does NOT have reviewer_label column
    cur.execute("""
        ALTER TABLE public.reviews DROP COLUMN IF EXISTS reviewer_label;
    """)
    conn.commit()
    print("Verified: public.reviews has NO reviewer_label column.")

    # Read migration 066
    with open("supabase/migrations/066_fix_pandit_detail_reviewer_label.sql", "r", encoding="utf-8") as f:
        m66_sql = f.read()

    cur.execute(m66_sql)
    conn.commit()
    print("Installed Migration 066 successfully!")

    # Setup test fixtures
    # 1. Devotee profile
    user_id = 'a0000001-0000-0000-0000-000000000001'
    pandit_id = 'b0000001-0000-0000-0000-000000000001'
    puja_id = 'c0000001-0000-0000-0000-000000000001'
    booking_id = 'd0000001-0000-0000-0000-000000000001'
    review_id = 'e0000001-0000-0000-0000-000000000001'
    temple_id = 'f0000001-0000-0000-0000-000000000001'

    # Clean existing fixtures
    cur.execute("DELETE FROM public.reviews WHERE pandit_id = %s", (pandit_id,))
    cur.execute("DELETE FROM public.bookings WHERE id = %s", (booking_id,))
    cur.execute("DELETE FROM public.pandit_temples WHERE pandit_id = %s", (pandit_id,))
    cur.execute("DELETE FROM public.temples WHERE id = %s", (temple_id,))
    cur.execute("DELETE FROM public.pandit_puja_services WHERE pandit_id = %s", (pandit_id,))
    cur.execute("DELETE FROM public.puja_services WHERE id = %s", (puja_id,))
    cur.execute("DELETE FROM public.pandit_service_areas WHERE pandit_id = %s", (pandit_id,))
    cur.execute("DELETE FROM public.pandit_profiles WHERE id = %s", (pandit_id,))
    cur.execute("DELETE FROM public.profiles WHERE id = %s", (user_id,))

    # Insert active profile
    cur.execute("""
        INSERT INTO public.profiles (id, display_name, status, avatar_url)
        VALUES (%s, 'Pt. Kashi Nath', 'active', 'https://avatar.png')
    """, (user_id,))

    # Insert approved pandit profile
    cur.execute("""
        INSERT INTO public.pandit_profiles (id, user_id, verification_status, bio, years_experience, languages, service_radius_km, kundli_enabled, kundli_price, public_status)
        VALUES (%s, %s, 'approved', 'Vedic scholar with 15 years experience in Kashi rituals', 15, ARRAY['Sanskrit', 'Hindi'], 25, true, 501, 'available')
    """, (pandit_id, user_id))

    # Insert service area
    cur.execute("""
        INSERT INTO public.pandit_service_areas (id, pandit_id, city, state, pincode, radius_km, latitude, longitude, is_active)
        VALUES (gen_random_uuid(), %s, 'Varanasi', 'Uttar Pradesh', '221001', 25, 25.3176, 82.9739, true)
    """, (pandit_id,))

    # Insert active puja service & offering
    cur.execute("""
        INSERT INTO public.puja_services (id, name, default_duration_minutes, allowed_modes, is_active)
        VALUES (%s, 'Maha Mrityunjaya Puja', 120, ARRAY['home', 'temple', 'remote']::public.service_mode[], true)
    """, (puja_id,))

    cur.execute("""
        INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, home_price, duration_minutes, is_active, currency)
        VALUES (%s, %s, 2100, 2500, 120, true, 'INR')
    """, (pandit_id, puja_id))

    # Insert booking & review
    cur.execute("""
        INSERT INTO public.bookings (id, puja_service_id, service_mode)
        VALUES (%s, %s, 'home')
    """, (booking_id, puja_id))

    cur.execute("""
        INSERT INTO public.reviews (id, pandit_id, booking_id, rating, comment, visibility_status)
        VALUES (%s, %s, %s, 5.0, 'Very authentic and spiritually uplifting ceremony.', 'published')
    """, (review_id, pandit_id, booking_id))

    # Insert temple association
    cur.execute("""
        INSERT INTO public.temples (id, name, city, is_active)
        VALUES (%s, 'Kashi Vishwanath Temple', 'Varanasi', true)
    """, (temple_id,))

    cur.execute("""
        INSERT INTO public.pandit_temples (pandit_id, temple_id, status, is_active)
        VALUES (%s, %s, 'approved', true)
    """, (pandit_id, temple_id))

    conn.commit()

    # TEST 1: Execute get_customer_pandit_detail for approved pandit with review
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res = cur.fetchone()[0]
    print("\n--- TEST 1: Approved Pandit with Review ---")
    print("Result Keys:", list(res.keys()))
    assert res['pandit']['display_name'] == 'Pt. Kashi Nath'
    assert res['pandit']['years_experience'] == 15
    assert res['pandit']['rating_avg'] == 5.0
    assert res['pandit']['rating_count'] == 1
    assert len(res['offerings']) == 1
    assert res['offerings'][0]['puja_service']['name'] == 'Maha Mrityunjaya Puja'
    assert len(res['reviews']) == 1
    review_item = res['reviews'][0]
    print("Review Item in Output:", json.dumps(review_item, indent=2))
    assert review_item['reviewer_label'] == 'Verified Devotee', f"Expected 'Verified Devotee', got {review_item.get('reviewer_label')}"
    assert review_item['puja_name'] == 'Maha Mrityunjaya Puja'
    assert review_item['service_mode'] == 'home'
    assert len(res['pandit']['temples']) == 1
    assert res['pandit']['temples'][0]['temple_name'] == 'Kashi Vishwanath Temple'
    print(">>> PASS: Test 1 passed completely!")

    # TEST 2: Pandit without reviews
    cur.execute("DELETE FROM public.reviews WHERE pandit_id = %s", (pandit_id,))
    conn.commit()
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res2 = cur.fetchone()[0]
    print("\n--- TEST 2: Approved Pandit without Reviews ---")
    assert res2['reviews'] == []
    assert res2['pandit']['rating_count'] == 0
    assert res2['pandit']['rating_avg'] is None
    print(">>> PASS: Test 2 passed completely!")

    # TEST 3: Inactive Profile returns NULL (Security check)
    cur.execute("UPDATE public.profiles SET status = 'suspended' WHERE id = %s", (user_id,))
    conn.commit()
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res3 = cur.fetchone()[0]
    print("\n--- TEST 3: Suspended Profile Security Check ---")
    assert res3 is None, f"Expected NULL for suspended profile, got {res3}"
    print(">>> PASS: Test 3 passed completely!")

    # Restore profile
    cur.execute("UPDATE public.profiles SET status = 'active' WHERE id = %s", (user_id,))
    conn.commit()

    # TEST 4: Unapproved Pandit returns NULL
    cur.execute("UPDATE public.pandit_profiles SET verification_status = 'pending' WHERE id = %s", (pandit_id,))
    conn.commit()
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res4 = cur.fetchone()[0]
    print("\n--- TEST 4: Pending Pandit Verification Check ---")
    assert res4 is None, f"Expected NULL for pending pandit, got {res4}"
    print(">>> PASS: Test 4 passed completely!")

    print("\nALL POSTGRESQL INTEGRATION TESTS FOR MIGRATION 066 PASSED!")

except Exception as e:
    conn.rollback()
    print("ERROR:", e)
    raise
finally:
    conn.close()

