from django.db import migrations


def create_spatial_index(apps, schema_editor):
    if schema_editor.connection.vendor != "postgresql":
        return
    with schema_editor.connection.cursor() as cursor:
        cursor.execute("CREATE EXTENSION IF NOT EXISTS postgis")
        cursor.execute(
            """
            CREATE INDEX IF NOT EXISTS buddy_locationpin_geo_gist
            ON buddy_locationpin
            USING GIST (
                (ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography)
            )
            """
        )


def drop_spatial_index(apps, schema_editor):
    if schema_editor.connection.vendor == "postgresql":
        with schema_editor.connection.cursor() as cursor:
            cursor.execute("DROP INDEX IF EXISTS buddy_locationpin_geo_gist")


class Migration(migrations.Migration):
    dependencies = [("buddy", "0003_user_account_type_user_bio_user_discovery_radius_km_and_more")]

    operations = [migrations.RunPython(create_spatial_index, drop_spatial_index)]
