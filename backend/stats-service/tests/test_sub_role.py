import pytest

from shared.disciplines.spec import SubRoleModel
from src.domain.sub_role import classify

MODEL = SubRoleModel("first", "second", 0.8, {"a": -4.0, "b": 4.0})


@pytest.mark.parametrize(
    ("seconds", "expected"),
    [
        ({"a": 3600.0}, "first"),
        ({"b": 3600.0}, "second"),
        ({"a": 5000.0, "b": 5000.0}, "generalist"),
        ({"new-hero": 90000.0}, "generalist"),  # no weight: sigmoid(0.8) = 0.69, not sure
        ({"a": 3600.0, "new-hero": 36000.0}, "generalist"),  # its time still dilutes the known hero
        ({"a": 3599.0}, None),
        ({}, None),
    ],
)
def test_classify(seconds, expected):
    assert classify(seconds, MODEL) == expected
