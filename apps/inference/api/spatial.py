"""Decode worker WKT and expose spatial measurements in original raster pixels."""

from shapely import wkt
from shapely.errors import GEOSException
from shapely.geometry import box, mapping


def polygon(row, image):
    try:
        geom = wkt.loads(row.geometry_wkt) if row.geometry_wkt else box(*row.bbox)
    except GEOSException as error:
        raise ValueError("Invalid worker WKT") from error
    if (
        geom.geom_type not in {"Polygon", "MultiPolygon"}
        or geom.is_empty
        or not geom.is_valid
        or geom.area <= 0
    ):
        return None
    x0, y0, x1, y1 = geom.bounds
    if x0 < 0 or y0 < 0 or x1 > image.width or y1 > image.height:
        return None
    return geom


def decode_polygons(worker):
    if (
        worker.room_instances is None
        or worker.icon_detections is None
        or worker.review_icon_detections is None
    ):
        raise ValueError("Missing geometry predictions")
    if any(not row.geometry_wkt or row.model_label is None for row in worker.room_instances):
        raise ValueError("Missing room polygon")
    rooms = [polygon(row, worker.image) for row in worker.room_instances]
    icons = worker.icon_detections + worker.review_icon_detections
    if any(row.class_ is None for row in icons):
        raise ValueError("Missing icon class")
    fixtures = [polygon(row, worker.image) for row in icons]
    # Keep indices aligned with the raw arrays, including unusable geometries.
    keys = {}

    def decoded(geom):
        key = keys.setdefault(geom.normalize().wkb, len(keys))
        return {"geometry": mapping(geom), "shape_id": key}

    return {
        "rooms": [decoded(room) if room is not None else None for room in rooms],
        "fixtures": [
            {
                **decoded(fixture),
                "room_distances": [
                    fixture.distance(room) if room is not None else None for room in rooms
                ],
            }
            if fixture is not None
            else None
            for fixture in fixtures
        ],
    }
