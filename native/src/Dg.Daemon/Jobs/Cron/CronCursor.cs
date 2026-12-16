namespace Dg.Daemon.Jobs.Cron;

/// <summary>A hand port of the CronDate walk of croner 11.0.1 for a pattern with no timezone option.</summary>
internal sealed class CronCursor
{
    private const int MaxYear = 10_000;
    private const int StarYearLimit = 3_000;
    private const int YearWindow = 400;
    private const int Done = -100;
    private const int Never = -200;

    private static readonly int[] DaysInMonth = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    private static readonly int[] NthBits = [1, 2, 4, 8, 16];
    private static readonly (CronPart Part, int Parent, int Offset)[] Steps =
    [
        (CronPart.Month, -1, 0),
        (CronPart.Day, 0, -1),
        (CronPart.Hour, 1, 0),
        (CronPart.Minute, 2, 0),
        (CronPart.Second, 3, 0),
    ];

    private long _year;
    private long _month;
    private long _day;
    private long _hour;
    private long _minute;
    private long _second;

    private CronCursor()
    {
    }

    public LocalFields Fields => new(_year, _month + 1, _day, _hour, _minute, _second);

    public static CronCursor At(long instant, ZoneClock clock)
    {
        var local = clock.Fields(instant);
        return new CronCursor
        {
            _year = local.Year,
            _month = local.Month - 1,
            _day = local.Day,
            _hour = local.Hour,
            _minute = local.Minute,
            _second = local.Second,
        };
    }

    public CronCursor Copy() => (CronCursor)MemberwiseClone();

    public bool Increment(CronPattern pattern)
    {
        _second += 1;
        Apply();
        return Recurse(pattern);
    }

    public bool Match(CronPattern pattern)
    {
        if (!pattern.StarYear && (_year < 0 || _year >= pattern.Year.Length || pattern.Year[_year] == 0))
            return false;
        for (var n = 0; n < Steps.Length; n++)
        {
            var (part, _, offset) = Steps[n];
            var values = pattern.Of(part);
            var index = Get(n) + offset;
            if (index < 0 || index >= values.Length)
                return false;
            var hit = values[index] != 0;
            if (part == CronPart.Day)
                hit = MatchDayValue(hit, _day, pattern);
            if (!hit)
                return false;
        }
        return true;
    }

    private bool Recurse(CronPattern pattern)
    {
        var start = _year;
        var step = 0;
        while (true)
        {
            if (pattern.StarYear && Math.Abs(_year - start) > YearWindow)
                return false;
            step = RecurseStep(pattern, step);
            if (step == Done)
                return true;
            if (step == Never)
                return false;
        }
    }

    private int RecurseStep(CronPattern pattern, int n)
    {
        if (n == 0 && !pattern.StarYear)
        {
            if (_year >= 0 && _year < pattern.Year.Length && pattern.Year[_year] == 0)
            {
                var next = -1L;
                for (var i = _year + 1; i < pattern.Year.Length && i < MaxYear; i++)
                {
                    if (pattern.Year[i] == 1)
                    {
                        next = i;
                        break;
                    }
                }
                if (next == -1)
                    return Never;
                _year = next;
                _month = 0;
                _day = 1;
                _hour = 0;
                _minute = 0;
                _second = 0;
            }
            if (_year >= MaxYear)
                return Never;
        }
        var found = FindNext(pattern, n);
        if (found > 1)
        {
            for (var a = n + 1; a < Steps.Length; a++)
                Set(a, -Steps[a].Offset);
            if (found == 3)
            {
                SetParent(n, GetParent(n) + 1);
                Set(n, -Steps[n].Offset);
                Apply();
                if (n == 0 && !pattern.StarYear)
                {
                    while (_year >= 0 && _year < pattern.Year.Length && pattern.Year[_year] == 0 && _year < MaxYear)
                        _year++;
                    if (_year >= MaxYear || _year >= pattern.Year.Length)
                        return Never;
                }
                return 0;
            }
            if (Apply())
                return n - 1;
        }
        n += 1;
        if (n >= Steps.Length)
            return Done;
        return (pattern.StarYear ? _year >= StarYearLimit : _year >= MaxYear) ? Never : n;
    }

    private int FindNext(CronPattern pattern, int n)
    {
        var (part, _, offset) = Steps[n];
        var values = pattern.Of(part);
        var before = Get(n);
        var lastDay = part == CronPart.Day ? LastDayOfMonth(_year, _month) : 0;
        for (var h = before + offset; h < values.Length; h++)
        {
            var hit = h >= 0 && values[h] != 0;
            if (part == CronPart.Day)
            {
                if (h - offset > lastDay)
                    continue;
                hit = MatchDayValue(hit, h - offset, pattern);
            }
            if (hit)
            {
                Set(n, h - offset);
                return before != h - offset ? 2 : 1;
            }
        }
        return 3;
    }

    private bool MatchDayValue(bool hit, long day, CronPattern pattern)
    {
        if (!hit && pattern.AnyNearestWeekday)
        {
            for (var i = 0; i < pattern.NearestWeekdays.Length; i++)
            {
                if (pattern.NearestWeekdays[i] == 0)
                    continue;
                var nearest = NearestWeekday(_year, _month, i + 1);
                if (nearest != -1 && nearest == day)
                {
                    hit = true;
                    break;
                }
            }
        }
        if (pattern.LastWeekday && day == LastWeekday(_year, _month))
            hit = true;
        if (pattern.LastDayOfMonth && day == LastDayOfMonth(_year, _month))
            hit = true;
        if (!pattern.StarDow)
        {
            var first = ZoneClock.Weekday(_year, _month, 1);
            var bits = pattern.DayOfWeek[(first + (day - 1)) % 7];
            var weekday = bits != 0 && ((bits & CronPattern.AllWeekdays) == 0 || IsNthWeekdayOfMonth(_year, _month, day, bits));
            hit = pattern.UseAndLogic || pattern.StarDom ? hit && weekday : hit || weekday;
        }
        return hit;
    }

    private bool Apply()
    {
        if (_month is > 11 or < 0 || _day > LastDayOfMonth(_year, _month) || _day < 1 || _hour is > 23 or < 0 || _minute is > 59 or < 0 || _second is > 59 or < 0)
        {
            var fields = ZoneClock.UtcFields(ZoneClock.MakeUtc(_year, _month, _day, _hour, _minute, _second));
            _year = fields.Year;
            _month = fields.Month - 1;
            _day = fields.Day;
            _hour = fields.Hour;
            _minute = fields.Minute;
            _second = fields.Second;
            return true;
        }
        return false;
    }

    private static long LastDayOfMonth(long year, long month) =>
        month switch
        {
            1 => ZoneClock.DaysInFebruary(year),
            >= 0 and <= 11 => DaysInMonth[month],
            _ => long.MaxValue,
        };

    private static long LastWeekday(long year, long month)
    {
        var last = LastDayOfMonth(year, month);
        var weekday = ZoneClock.Weekday(year, month, last);
        return weekday == 0 ? last - 2 : weekday == 6 ? last - 1 : last;
    }

    private static long NearestWeekday(long year, long month, long day)
    {
        var last = LastDayOfMonth(year, month);
        if (day > last)
            return -1;
        return ZoneClock.Weekday(year, month, day) switch
        {
            0 => day == last ? day - 2 : day + 1,
            6 => day == 1 ? day + 2 : day - 1,
            _ => day,
        };
    }

    private static bool IsNthWeekdayOfMonth(long year, long month, long day, int bits)
    {
        var weekday = ZoneClock.Weekday(year, month, day);
        var count = 0;
        for (var d = 1L; d <= day; d++)
        {
            if (ZoneClock.Weekday(year, month, d) == weekday)
                count++;
        }
        if ((bits & CronPattern.AllWeekdays) != 0 && count is >= 1 and <= 5 && (NthBits[count - 1] & bits) != 0)
            return true;
        if ((bits & 32) != 0)
        {
            var last = LastDayOfMonth(year, month);
            for (var d = day + 1; d <= last; d++)
            {
                if (ZoneClock.Weekday(year, month, d) == weekday)
                    return false;
            }
            return true;
        }
        return false;
    }

    private long Get(int n) =>
        n switch
        {
            0 => _month,
            1 => _day,
            2 => _hour,
            3 => _minute,
            _ => _second,
        };

    private void Set(int n, long value)
    {
        switch (n)
        {
            case 0:
                _month = value;
                break;
            case 1:
                _day = value;
                break;
            case 2:
                _hour = value;
                break;
            case 3:
                _minute = value;
                break;
            default:
                _second = value;
                break;
        }
    }

    private long GetParent(int n) => n == 0 ? _year : Get(Steps[n].Parent);

    private void SetParent(int n, long value)
    {
        if (n == 0)
            _year = value;
        else
            Set(Steps[n].Parent, value);
    }
}
