import ctypes as c, sys, json
k=c.windll.kernel32
h=k.OpenProcess(0x410,False,int(sys.argv[1]))
io=(c.c_ulonglong*6)()
mem=(c.c_size_t*10)()
assert h and k.GetProcessIoCounters(h,c.byref(io))
assert c.windll.psapi.GetProcessMemoryInfo(h,c.byref(mem),c.sizeof(mem))
print(json.dumps(dict(write=io[4],rss=mem[2],peak=mem[1])))
