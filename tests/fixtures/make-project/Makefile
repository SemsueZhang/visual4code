.RECIPEPREFIX := >

CXX := g++
CXXFLAGS := -std=c++17 -g -O0 -fno-eliminate-unused-debug-symbols
TARGET := build/project-demo.exe
SOURCES := main.cpp list.cpp

$(TARGET): $(SOURCES)
>mkdir -p build
>$(CXX) $(CXXFLAGS) $(SOURCES) -o $(TARGET)

clean:
>rm -rf build
